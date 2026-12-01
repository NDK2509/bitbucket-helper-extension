import { isApiError } from '../api/errors';
import { isSameUser } from '../api/identity';
import type {
  BitbucketUser,
  Page,
  PullRequest,
  RepoRef,
  RepositoryInfo,
  WorkspaceRef,
} from '../api/types';
import { repoKey } from '../api/types';
import { MAX_REVIEWER_LOOKUPS_PER_POLL } from '../poll/pollEngine';
import type { Role } from '../poll/pollEngine';
import { classifyFromList } from '../poll/sources';

/** The read-only client calls the diagnostics make (lets tests pass a fake). */
export interface DiagnoseClient {
  getCurrentUser(signal?: AbortSignal): Promise<BitbucketUser>;
  getRepository(repo: RepoRef, signal?: AbortSignal): Promise<RepositoryInfo | undefined>;
  listOpenPullRequests(repo: RepoRef, signal?: AbortSignal): Promise<Page<PullRequest>>;
  getPullRequest(
    repo: RepoRef,
    prId: number,
    signal?: AbortSignal,
  ): Promise<PullRequest | undefined>;
  listWorkspaces(signal?: AbortSignal): Promise<Page<WorkspaceRef>>;
}

export interface DiagnoseInput {
  repositories: RepoRef[];
  includeRoles: Role[];
  discoveryMode: string;
}

type Attempt<T> =
  { ok: true; value: T } | { ok: false; kind: string; status?: number; message: string };

async function attempt<T>(call: () => Promise<T>): Promise<Attempt<T>> {
  try {
    return { ok: true, value: await call() };
  } catch (error) {
    if (isApiError(error)) {
      return {
        ok: false,
        kind: error.kind,
        message: error.message,
        ...(error.status !== undefined ? { status: error.status } : {}),
      };
    }
    return { ok: false, kind: 'unknown', message: 'An unexpected error occurred.' };
  }
}

function failure(result: Extract<Attempt<unknown>, { ok: false }>): string {
  const status = result.status !== undefined ? ` (HTTP ${result.status})` : '';
  return `FAILED ${result.kind}${status}: ${result.message}`;
}

/** Workspace slugs that look like what the user typed (same letters, ignoring case and punctuation). */
export function closeSlugs(typed: string, candidates: readonly string[]): string[] {
  const squash = (value: string): string => value.toLowerCase().replace(/[^a-z0-9]/g, '');
  const wanted = squash(typed);
  if (!wanted) {
    return [];
  }
  return candidates.filter((slug) => {
    const candidate = squash(slug);
    return candidate.includes(wanted) || (candidate.length >= 4 && wanted.includes(candidate));
  });
}

const SLUG_HELP =
  'A workspace slug is the first path segment of a repository URL (bitbucket.org/<workspace>/<repo>), ' +
  'not the workspace display name shown in the UI.';

/**
 * Read-only check of everything that decides whether a PR shows up: identity, each
 * configured repository (GET repository, GET pull requests) and the role decision for each
 * listed PR. Returns report lines; never includes credentials, titles, comments or code.
 */
export async function runDiagnostics(
  client: DiagnoseClient,
  input: DiagnoseInput,
  signal?: AbortSignal,
): Promise<string[]> {
  const lines: string[] = [
    'Bitbucket PR diagnostics (read-only; no secrets or PR contents are printed)',
  ];
  const add = (line = ''): void => void lines.push(line);

  add(
    `Settings: discovery.mode=${input.discoveryMode}, includeRoles=${input.includeRoles.join(',')}, ` +
      `repositories=${input.repositories.length}`,
  );
  if (input.discoveryMode === 'auto' && input.repositories.length > 0) {
    add(
      'Note: mode "auto" ignores bitbucketPr.repositories; set the mode to "both" or "explicit".',
    );
  }

  const user = await attempt(() => client.getCurrentUser(signal));
  if (!user.ok) {
    add(`GET /user: ${failure(user)}`);
    add(
      user.kind === 'auth'
        ? 'Sign in again (Bitbucket PR: Sign In); the stored token was rejected.'
        : 'Cannot continue without the signed-in user.',
    );
    return lines;
  }
  const me = user.value;
  add(
    `Signed in as: ${me.displayName} (GET /user: ok; uuid ${/^\{.*\}$/.test(me.uuid) ? 'has' : 'has no'} braces, ` +
      `account id ${me.accountId ? 'present' : 'absent'})`,
  );

  const workspaces = await attempt(() => client.listWorkspaces(signal));
  let workspaceSlugs: string[] | undefined;
  if (workspaces.ok) {
    workspaceSlugs = workspaces.value.items.map((w) => w.slug);
    add(
      `Workspaces visible to this token (GET /user/workspaces): ${workspaceSlugs.length}` +
        `${workspaceSlugs.length > 0 ? ` - ${workspaceSlugs.join(', ')}` : ''}`,
    );
  } else {
    add(`Workspaces (GET /user/workspaces): ${failure(workspaces)}`);
    if (workspaces.kind === 'forbidden') {
      add('  The token lacks read:workspace:bitbucket, so workspace slugs cannot be listed.');
    }
  }

  if (input.repositories.length === 0) {
    add('No repositories are configured in bitbucketPr.repositories.');
  }

  let sawNotFound = false;
  for (const repo of input.repositories) {
    add();
    add(`Repository ${repoKey(repo)}`);
    sawNotFound =
      (await diagnoseRepository(client, repo, me, input, workspaceSlugs, add, signal)) ||
      sawNotFound;
  }

  if (sawNotFound) {
    add();
    add(
      `Hint: ${SLUG_HELP} Open the repository in your browser and copy the two segments after bitbucket.org/.`,
    );
  }
  return lines;
}

/** Returns true when the repository answered 404. */
async function diagnoseRepository(
  client: DiagnoseClient,
  repo: RepoRef,
  me: BitbucketUser,
  input: DiagnoseInput,
  workspaceSlugs: string[] | undefined,
  add: (line?: string) => void,
  signal?: AbortSignal,
): Promise<boolean> {
  const info = await attempt(() => client.getRepository(repo, signal));
  if (info.ok) {
    const canonical = info.value?.fullName;
    add(`  GET repository: ok${canonical ? ` (canonical name ${canonical})` : ''}`);
    if (canonical && canonical !== repoKey(repo)) {
      add(
        `  Note: Bitbucket spells it ${canonical}; matching is case-insensitive, so this is only cosmetic.`,
      );
    }
  } else {
    add(`  GET repository: ${failure(info)}`);
    if (info.kind === 'forbidden') {
      add(
        '  The token cannot read this repository (needs read:repository:bitbucket and access to it).',
      );
    }
  }

  const list = await attempt(() => client.listOpenPullRequests(repo, signal));
  if (!list.ok) {
    add(`  GET pullrequests?state=OPEN: ${failure(list)}`);
    if (list.kind === 'forbidden') {
      add('  The token needs read:pullrequest:bitbucket.');
    }
  } else {
    const prs = list.value.items;
    add(
      `  GET pullrequests?state=OPEN: ok, ${prs.length} open PR(s)${list.value.truncated ? ' (more exist; truncated at the fetch cap)' : ''}`,
    );
    let lookups = 0;
    let matched = 0;
    for (const pr of prs) {
      const verdict = await decideRole(
        client,
        repo,
        pr,
        me,
        lookups < MAX_REVIEWER_LOOKUPS_PER_POLL,
        signal,
      );
      if (verdict.lookedUp) {
        lookups += 1;
      }
      if (verdict.role) {
        matched += 1;
      }
      const hidden =
        verdict.role !== undefined && !input.includeRoles.includes(verdict.role)
          ? ' [hidden: role excluded by bitbucketPr.includeRoles]'
          : '';
      add(`  #${pr.id}: ${verdict.text}${hidden}`);
    }
    if (prs.length > 0 && matched === 0) {
      add(
        `  None of the ${prs.length} open PR(s) is yours: check that the token belongs to the same Bitbucket account ` +
          `(${me.displayName}) that is listed as author or reviewer in the Bitbucket UI.`,
      );
    }
  }

  const notFound = !info.ok && info.kind === 'notFound';
  if (notFound || (!list.ok && list.kind === 'notFound')) {
    add(`  404: Bitbucket cannot see ${repoKey(repo)} with this token.`);
    if (workspaceSlugs) {
      const known = workspaceSlugs.some(
        (slug) => slug.toLowerCase() === repo.workspace.toLowerCase(),
      );
      if (known) {
        add(
          `  Workspace "${repo.workspace}" is visible to the token, so the repository slug "${repo.slug}" is probably wrong.`,
        );
      } else {
        const close = closeSlugs(repo.workspace, workspaceSlugs);
        add(
          `  Workspace "${repo.workspace}" is not among the workspaces visible to the token.` +
            (close.length > 0 ? ` Did you mean: ${close.join(', ')}?` : ''),
        );
      }
    }
    return true;
  }
  return false;
}

interface Verdict {
  text: string;
  role?: Role;
  lookedUp: boolean;
}

/** Mirrors the poll engine: list payload first, then (when it cannot tell) a per-PR lookup. */
async function decideRole(
  client: DiagnoseClient,
  repo: RepoRef,
  pr: PullRequest,
  me: BitbucketUser,
  mayLookUp: boolean,
  signal?: AbortSignal,
): Promise<Verdict> {
  const fromList = classifyFromList(pr, me);
  const listed = pr.reviewers === undefined ? 'none' : String(pr.reviewers.length);
  if (fromList === 'author') {
    return { text: 'role=author', role: 'author', lookedUp: false };
  }
  if (fromList === 'reviewer') {
    return {
      text: `role=reviewer (the list payload names me; ${listed} reviewer(s))`,
      role: 'reviewer',
      lookedUp: false,
    };
  }
  if (fromList === undefined) {
    return {
      text: `not mine (the list payload has ${listed} reviewer(s): ${names(pr.reviewers)}; none is me)`,
      lookedUp: false,
    };
  }
  if (!mayLookUp) {
    return {
      text: `not checked (list payload has reviewers=${listed}; over the lookup cap of ${MAX_REVIEWER_LOOKUPS_PER_POLL})`,
      lookedUp: false,
    };
  }
  const detail = await attempt(() => client.getPullRequest(repo, pr.id, signal));
  if (!detail.ok) {
    return { text: `unknown, PR lookup ${failure(detail)}`, lookedUp: true };
  }
  const reviewers = detail.value?.reviewers;
  if (!reviewers) {
    return { text: 'unknown, the PR lookup returned no reviewers field', lookedUp: true };
  }
  if (reviewers.some((r) => isSameUser(r, me))) {
    return {
      text: `role=reviewer (found by PR lookup; list reviewers=${listed}, lookup reviewers=${reviewers.length})`,
      role: 'reviewer',
      lookedUp: true,
    };
  }
  return {
    text: `not mine (PR lookup: ${reviewers.length} reviewer(s): ${names(reviewers)}; none is me)`,
    lookedUp: true,
  };
}

function names(users: readonly BitbucketUser[] | undefined): string {
  return users && users.length > 0 ? users.map((u) => u.displayName).join(', ') : '-';
}
