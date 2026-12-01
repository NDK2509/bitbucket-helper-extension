import type { ConflictState } from './review';
import type {
  BitbucketUser,
  InlineAnchor,
  Participant,
  PullRequest,
  PullRequestComment,
  RepoRef,
  RepositoryInfo,
  WorkspaceRef,
} from './types';

type Json = Record<string, unknown>;

function isObject(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function str(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

function num(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function nested(value: unknown, ...path: string[]): unknown {
  let current: unknown = value;
  for (const key of path) {
    if (!isObject(current)) {
      return undefined;
    }
    current = current[key];
  }
  return current;
}

export function mapUser(value: unknown): BitbucketUser | undefined {
  if (!isObject(value)) {
    return undefined;
  }
  const accountId = str(value.account_id);
  const nickname = str(value.nickname);
  const uuid = str(value.uuid) ?? accountId;
  if (!uuid) {
    return undefined;
  }
  return {
    uuid,
    displayName: str(value.display_name) ?? nickname ?? 'Unknown user',
    ...(nickname ? { nickname } : {}),
    ...(accountId ? { accountId } : {}),
  };
}

/** One `participants[]` item (`user`, `approved`, `state`); undefined without a usable user. */
function mapParticipant(value: unknown): Participant | undefined {
  if (!isObject(value)) {
    return undefined;
  }
  const user = mapUser(value.user);
  if (!user) {
    return undefined;
  }
  const state = str(value.state);
  return {
    user,
    approved: value.approved === true || state === 'approved',
    changesRequested: state === 'changes_requested',
    isReviewer: value.role === 'REVIEWER',
  };
}

/** The fields of `GET /repositories/{workspace}/{repo}` the diagnostics use. */
export function mapRepository(value: unknown): RepositoryInfo | undefined {
  const fullName = str(nested(value, 'full_name'));
  return fullName ? { fullName } : undefined;
}

/** Returns undefined when the payload lacks the minimum fields (id, updated_on). */
export function mapPullRequest(value: unknown): PullRequest | undefined {
  if (!isObject(value)) {
    return undefined;
  }
  const id = num(value.id);
  const updatedOn = str(value.updated_on);
  if (id === undefined || updatedOn === undefined) {
    return undefined;
  }
  const reviewers = Array.isArray(value.reviewers)
    ? value.reviewers.map(mapUser).filter((u): u is BitbucketUser => u !== undefined)
    : undefined;
  const participants = Array.isArray(value.participants)
    ? value.participants.map(mapParticipant).filter((p): p is Participant => p !== undefined)
    : undefined;
  const author = mapUser(value.author);
  const destinationRepo = parseFullName(nested(value, 'destination', 'repository', 'full_name'));
  return {
    id,
    title: str(value.title) ?? `Pull request ${id}`,
    // UNVERIFIED against the live API (spike S3): `description` is expected; `summary.raw` is a fallback.
    description: str(value.description) ?? str(nested(value, 'summary', 'raw')) ?? '',
    state: str(value.state) ?? 'OPEN',
    draft: value.draft === true,
    ...(author ? { author } : {}),
    ...(reviewers ? { reviewers } : {}),
    ...(participants ? { participants } : {}),
    ...(destinationRepo ? { destinationRepo } : {}),
    sourceBranch: str(nested(value, 'source', 'branch', 'name')) ?? '',
    destinationBranch: str(nested(value, 'destination', 'branch', 'name')) ?? '',
    commentCount: num(value.comment_count) ?? 0,
    taskCount: num(value.task_count) ?? 0,
    createdOn: str(value.created_on) ?? updatedOn,
    updatedOn,
    ...optionalHtmlUrl(value),
  };
}

/**
 * Git conflict state from `GET .../pullrequests/{id}/mergeability/checks`: the
 * `git_mergeability_check` entry with `status` FAILED + `reason` "conflicts", or PASSED +
 * "clean". Anything else (no such check, UNKNOWN, PENDING, SKIPPED, `merge_impossible`)
 * is undefined: the swagger says UNKNOWN "doesn't imply the pull request is conflict-free".
 */
export function mapConflictState(value: unknown): ConflictState | undefined {
  const values = nested(value, 'values');
  const check = Array.isArray(values)
    ? values.find((v) => isObject(v) && v.type === 'git_mergeability_check')
    : undefined;
  if (!isObject(check)) {
    return undefined;
  }
  if (check.status === 'FAILED' && check.reason === 'conflicts') {
    return 'conflicts';
  }
  return check.status === 'PASSED' && check.reason === 'clean' ? 'clean' : undefined;
}

/** `workspace/repo_slug` -> parts; undefined for anything else. */
function parseFullName(value: unknown): RepoRef | undefined {
  const parts = typeof value === 'string' ? value.split('/') : [];
  const [workspace, slug] = parts;
  return parts.length === 2 && workspace && slug ? { workspace, slug } : undefined;
}

/** One `GET /user/workspaces` item (`workspace_access`). */
export function mapWorkspaceAccess(value: unknown): WorkspaceRef | undefined {
  const slug = str(nested(value, 'workspace', 'slug'));
  const uuid = str(nested(value, 'workspace', 'uuid'));
  return slug && uuid ? { slug, uuid } : undefined;
}

function optionalHtmlUrl(value: Json): { htmlUrl?: string } {
  const href = str(nested(value, 'links', 'html', 'href'));
  return href ? { htmlUrl: href } : {};
}

function mapInline(value: unknown): InlineAnchor | undefined {
  if (!isObject(value)) {
    return undefined;
  }
  const path = str(value.path);
  if (!path) {
    return undefined;
  }
  const to = num(value.to);
  const from = num(value.from);
  const line = to ?? from;
  return {
    path,
    ...(line !== undefined ? { line } : {}),
    ...(to !== undefined ? { to } : {}),
    ...(from !== undefined ? { from } : {}),
  };
}

/**
 * Returns undefined for comments that must not be shown: deleted comments,
 * pending (draft review) comments, and payloads without an id.
 */
export function mapComment(value: unknown): PullRequestComment | undefined {
  if (!isObject(value)) {
    return undefined;
  }
  const id = num(value.id);
  if (id === undefined || value.deleted === true || value.pending === true) {
    return undefined;
  }
  const author = mapUser(value.user);
  const parentId = num(nested(value, 'parent', 'id'));
  const inline = mapInline(value.inline);
  const createdOn = str(value.created_on) ?? '';
  return {
    id,
    ...(parentId !== undefined ? { parentId } : {}),
    createdOn,
    updatedOn: str(value.updated_on) ?? createdOn,
    text: str(nested(value, 'content', 'raw')) ?? '',
    ...(author ? { author } : {}),
    ...(inline ? { inline } : {}),
    resolved: isObject(value.resolution),
    ...optionalHtmlUrl(value),
  };
}
