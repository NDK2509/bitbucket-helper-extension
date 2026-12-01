import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../../src/api/errors';
import type { ConflictState } from '../../../src/api/review';
import type {
  Page,
  PullRequest,
  PullRequestComment,
  RepoRef,
  WorkspaceRef,
} from '../../../src/api/types';
import { WorkspaceDirectory } from '../../../src/discovery/workspaceDirectory';
import type { WorkspaceLister } from '../../../src/discovery/workspaceDirectory';
import {
  MAX_CONFLICT_CHECKS_PER_POLL,
  MAX_REVIEWER_LOOKUPS_PER_POLL,
  PollEngine,
  REVIEWER_LOOKUP_RETRY_MS,
  STALE_ANSWER_INTERVALS,
} from '../../../src/poll/pollEngine';
import type { PollConfig, PollSource } from '../../../src/poll/pollEngine';
import { StateStore } from '../../../src/state/stateStore';
import { buildTree } from '../../../src/views/treeModel';
import type { TreeNode } from '../../../src/views/treeModel';
import { ALICE, FakeMemento, ME, makeComment, makePr, testLogger } from '../helpers';

const REPO: RepoRef = { workspace: 'ws', slug: 'repo' };
const KEY = 'ws/repo#1';

class FakeLister implements WorkspaceLister {
  workspaces: WorkspaceRef[] = [];
  error: ApiError | undefined;
  calls = 0;
  async listWorkspaces(): Promise<Page<WorkspaceRef>> {
    this.calls += 1;
    if (this.error) throw this.error;
    return { items: this.workspaces, truncated: false };
  }
}

class FakeSource implements PollSource {
  prs = new Map<string, PullRequest[]>();
  authored = new Map<string, PullRequest[]>();
  authoredErrors = new Map<string, ApiError>();
  /** Answers for per-PR lookups, keyed `ws/repo#id`; defaults to the PR as listed. */
  details = new Map<string, PullRequest>();
  comments = new Map<string, PullRequestComment[]>();
  /** Answers for conflict checks, keyed `ws/repo#id`; undefined means "could not tell". */
  conflicts = new Map<string, ConflictState | undefined>();
  conflictErrors = new Map<string, ApiError>();
  errors = new Map<string, ApiError>();
  nearLimit = false;
  calls: string[] = [];
  lastRateLimit = {
    get nearLimit() {
      return source.nearLimit;
    },
  };

  async getCurrentUser() {
    this.calls.push('user');
    return ME;
  }
  async listOpenPullRequests(repo: RepoRef) {
    const id = `${repo.workspace}/${repo.slug}`;
    this.calls.push(`list:${id}`);
    const error = this.errors.get(id);
    if (error) throw error;
    return { items: this.prs.get(id) ?? [], truncated: false };
  }
  async listAuthoredPullRequests(workspace: string, userUuid: string) {
    this.calls.push(`authored:${workspace}:${userUuid}`);
    const error = this.authoredErrors.get(workspace);
    if (error) throw error;
    return { items: this.authored.get(workspace) ?? [], truncated: false };
  }
  async getPullRequest(repo: RepoRef, prId: number) {
    const key = `${repo.workspace}/${repo.slug}#${prId}`;
    this.calls.push(`detail:${key}`);
    return (
      this.details.get(key) ??
      this.prs.get(`${repo.workspace}/${repo.slug}`)?.find((p) => p.id === prId)
    );
  }
  async getConflictState(repo: RepoRef, prId: number) {
    const key = `${repo.workspace}/${repo.slug}#${prId}`;
    this.calls.push(`conflict:${key}`);
    const error = this.conflictErrors.get(key);
    if (error) throw error;
    return this.conflicts.get(key);
  }
  async listComments(repo: RepoRef, prId: number) {
    this.calls.push(`comments:${prId}`);
    return {
      items: this.comments.get(`${repo.workspace}/${repo.slug}#${prId}`) ?? [],
      truncated: false,
    };
  }
}

let source: FakeSource;
let lister: FakeLister;
let memento: FakeMemento;
let config: PollConfig;

const NO_MERGE_POLICY: PollConfig['mergePolicy'] = {
  enabled: false,
  requiredOnlyWhenReviewer: false,
  rule: { minApprovals: 0, requiredApprovers: [], anyOf: [] },
  overrides: [],
};
const POLICY_ON: PollConfig['mergePolicy'] = {
  enabled: true,
  requiredOnlyWhenReviewer: false,
  rule: { minApprovals: 1, requiredApprovers: [], anyOf: [] },
  overrides: [],
};
const REFRESH_MS = 10 * 60_000;
const STATUS_DOTS: PollConfig['statusDots'] = {
  enabled: true,
  reviewRefreshMs: REFRESH_MS,
  mergeRefreshMs: REFRESH_MS,
};
const DISCOVERY_OFF: PollConfig['discovery'] = {
  enabled: false,
  includeWorkspaces: [],
  excludeWorkspaces: [],
  workspaceListTtlHours: 24,
};
const DISCOVERY_ON: PollConfig['discovery'] = { ...DISCOVERY_OFF, enabled: true };

function newEngine(): PollEngine {
  return new PollEngine(
    source,
    new StateStore(memento, testLogger),
    () => config,
    testLogger,
    new WorkspaceDirectory(lister, memento, testLogger),
  );
}

beforeEach(() => {
  testLogger.lines.length = 0;
  source = new FakeSource();
  lister = new FakeLister();
  memento = new FakeMemento();
  config = {
    repositories: [REPO],
    includeRoles: ['author', 'reviewer'],
    discovery: DISCOVERY_OFF,
    mergePolicy: NO_MERGE_POLICY,
    statusDots: STATUS_DOTS,
  };
});

describe('PollEngine', () => {
  it('baselines on first poll and reports a later comment once', async () => {
    source.prs.set('ws/repo', [makePr(1, { commentCount: 1 })]);
    source.comments.set(KEY, [makeComment(10)]);
    const engine = newEngine();

    const first = await engine.pollOnce();
    expect(first.activity).toEqual({ newPrs: [], newComments: [] });
    expect(engine.getSnapshots()[0]?.prs[0]?.comments).toHaveLength(1);

    source.prs.set('ws/repo', [makePr(1, { commentCount: 2, updatedOn: '2026-11-03T00:00:00Z' })]);
    source.comments.set(KEY, [makeComment(10), makeComment(11)]);
    const second = await engine.pollOnce();
    expect(second.activity.newComments).toEqual([{ prKey: KEY, commentId: 11 }]);

    const third = await engine.pollOnce();
    expect(third.activity).toEqual({ newPrs: [], newComments: [] });
  });

  it('makes no per-PR calls when nothing changed', async () => {
    source.prs.set('ws/repo', [makePr(1)]);
    const engine = newEngine();
    await engine.pollOnce();
    source.calls = [];
    await engine.pollOnce();
    expect(source.calls).toEqual(['list:ws/repo']);
  });

  it('refetches comments when only comment_count changes (updated_on may not move)', async () => {
    source.prs.set('ws/repo', [makePr(1, { commentCount: 0 })]);
    const engine = newEngine();
    await engine.pollOnce();
    source.prs.set('ws/repo', [makePr(1, { commentCount: 1 })]);
    source.comments.set(KEY, [makeComment(10)]);
    const result = await engine.pollOnce();
    expect(result.activity.newComments).toHaveLength(1);
  });

  it('does not re-announce after a restart (comments are refetched once, silently)', async () => {
    source.prs.set('ws/repo', [makePr(1, { commentCount: 1 })]);
    source.comments.set(KEY, [makeComment(10)]);
    await newEngine().pollOnce();

    const restarted = newEngine();
    source.calls = [];
    const result = await restarted.pollOnce();
    expect(result.activity).toEqual({ newPrs: [], newComments: [] });
    expect(source.calls).toContain('comments:1');
    expect(restarted.getSnapshots()[0]?.prs[0]?.comments).toHaveLength(1);
  });

  it('reports a new PR only after the baseline, without flooding its old comments', async () => {
    const engine = newEngine();
    await engine.pollOnce();
    source.prs.set('ws/repo', [makePr(1, { commentCount: 2 })]);
    source.comments.set(KEY, [makeComment(1), makeComment(2)]);
    const result = await engine.pollOnce();
    expect(result.activity).toEqual({ newPrs: [KEY], newComments: [] });
  });

  it('keeps only PRs where I am author or reviewer, and honours includeRoles', async () => {
    source.prs.set('ws/repo', [
      makePr(1),
      makePr(2, { author: ALICE, reviewers: [ME] }),
      makePr(3, { author: ALICE, reviewers: [] }),
    ]);
    const engine = newEngine();
    await engine.pollOnce();
    expect(engine.getSnapshots()[0]?.prs.map((p) => [p.pr.id, p.role])).toEqual([
      [1, 'author'],
      [2, 'reviewer'],
    ]);

    config = { ...config, includeRoles: ['reviewer'] };
    await engine.pollOnce();
    expect(engine.getSnapshots()[0]?.prs.map((p) => p.pr.id)).toEqual([2]);
  });

  it('fetches the signed-in user only once', async () => {
    const engine = newEngine();
    await engine.pollOnce();
    await engine.pollOnce();
    expect(source.calls.filter((c) => c === 'user')).toHaveLength(1);
  });

  it('records a 404 on one repository and continues with the others', async () => {
    const other: RepoRef = { workspace: 'ws', slug: 'other' };
    config = { ...config, repositories: [REPO, other] };
    source.errors.set('ws/repo', new ApiError('notFound', 'nf', 404));
    source.prs.set('ws/other', [makePr(5)]);
    const engine = newEngine();
    await engine.pollOnce();
    const snapshots = engine.getSnapshots();
    expect(snapshots.find((s) => s.repo.slug === 'repo')?.error?.kind).toBe('notFound');
    expect(snapshots.find((s) => s.repo.slug === 'other')?.prs).toHaveLength(1);
  });

  it('propagates fatal errors (auth, rate limit, network)', async () => {
    for (const kind of ['auth', 'rateLimited', 'network', 'server'] as const) {
      source.errors.set('ws/repo', new ApiError(kind, kind));
      await expect(newEngine().pollOnce()).rejects.toMatchObject({ kind });
    }
  });

  it('keeps the last known PRs when a repository starts failing', async () => {
    source.prs.set('ws/repo', [makePr(1)]);
    const engine = newEngine();
    await engine.pollOnce();
    source.errors.set('ws/repo', new ApiError('forbidden', 'denied', 403));
    await engine.pollOnce();
    const snapshot = engine.getSnapshots()[0];
    expect(snapshot?.error?.kind).toBe('forbidden');
    expect(snapshot?.prs).toHaveLength(1);
  });

  it('drops snapshots of repositories that are no longer configured', async () => {
    const engine = newEngine();
    await engine.pollOnce();
    config = { ...config, repositories: [] };
    await engine.pollOnce();
    expect(engine.getSnapshots()).toEqual([]);
  });

  it('forwards the near-limit flag', async () => {
    source.nearLimit = true;
    expect((await newEngine().pollOnce()).nearLimit).toBe(true);
  });

  it('passes the abort signal to every request', async () => {
    source.prs.set('ws/repo', [makePr(1)]);
    const spy = vi.spyOn(source, 'listOpenPullRequests');
    const controller = new AbortController();
    await newEngine().pollOnce(controller.signal);
    expect(spy).toHaveBeenCalledWith(REPO, controller.signal);
  });

  it('never logs comment text or titles', async () => {
    source.prs.set('ws/repo', [makePr(1, { title: 'TOP-SECRET-TITLE', commentCount: 1 })]);
    source.comments.set(KEY, [makeComment(1, { text: 'TOP-SECRET-BODY' })]);
    testLogger.lines.length = 0;
    await newEngine().pollOnce();
    expect(testLogger.lines.join('\n')).not.toMatch(/TOP-SECRET/);
  });
});

const WS1: WorkspaceRef = { slug: 'ws', uuid: '{ws-uuid}' };
const WS2: WorkspaceRef = { slug: 'other-ws', uuid: '{ws2-uuid}' };
const OTHER_REPO: RepoRef = { workspace: 'other-ws', slug: 'lib' };

function authoredIn(repo: RepoRef, id: number, extra: Partial<PullRequest> = {}): PullRequest {
  return makePr(id, { destinationRepo: repo, ...extra });
}

describe('PollEngine in explicit mode', () => {
  it('never makes a discovery request, even when workspaces exist', async () => {
    lister.workspaces = [WS1, WS2];
    source.prs.set('ws/repo', [makePr(1)]);
    const engine = newEngine();
    await engine.pollOnce();
    expect(lister.calls).toBe(0);
    expect(source.calls.some((c) => c.startsWith('authored:'))).toBe(false);
    expect(engine.getDiscoveryStatus()).toEqual({ state: 'off', reason: 'disabled' });
  });
});

describe('PollEngine workspace discovery', () => {
  beforeEach(() => {
    config = { ...config, repositories: [], discovery: DISCOVERY_ON };
    lister.workspaces = [WS1, WS2];
  });

  it('queries every workspace once per poll with my uuid and shows its authored PRs', async () => {
    source.authored.set('ws', [authoredIn(REPO, 1)]);
    source.authored.set('other-ws', [authoredIn(OTHER_REPO, 7)]);
    const engine = newEngine();
    await engine.pollOnce();

    expect(source.calls.filter((c) => c.startsWith('authored:'))).toEqual([
      'authored:ws:{me}',
      'authored:other-ws:{me}',
    ]);
    const snapshots = engine.getSnapshots();
    expect(snapshots.map((s) => `${s.repo.workspace}/${s.repo.slug}`)).toEqual([
      'ws/repo',
      'other-ws/lib',
    ]);
    expect(snapshots.flatMap((s) => s.prs.map((p) => [p.key, p.role]))).toEqual([
      ['ws/repo#1', 'author'],
      ['other-ws/lib#7', 'author'],
    ]);
    expect(engine.getDiscoveryStatus()).toEqual({
      state: 'active',
      workspaceCount: 2,
      queriedCount: 2,
      workspaceErrors: [],
    });
  });

  it('feeds discovered PRs through the same comment pipeline', async () => {
    source.authored.set('ws', [authoredIn(REPO, 1, { commentCount: 1 })]);
    source.comments.set(KEY, [makeComment(10)]);
    const engine = newEngine();
    await engine.pollOnce();
    expect(engine.findPr(KEY)?.comments).toHaveLength(1);

    source.authored.set('ws', [
      authoredIn(REPO, 1, { commentCount: 2, updatedOn: '2026-11-03T00:00:00Z' }),
    ]);
    source.comments.set(KEY, [makeComment(10), makeComment(11)]);
    const second = await engine.pollOnce();
    expect(second.activity.newComments).toEqual([{ prKey: KEY, commentId: 11 }]);
  });

  it('baselines a workspace on its first visit and reports later PRs as new once', async () => {
    source.authored.set('ws', [authoredIn(REPO, 1, { commentCount: 1 })]);
    source.comments.set(KEY, [makeComment(10)]);
    const engine = newEngine();
    const first = await engine.pollOnce();
    expect(first.activity).toEqual({ newPrs: [], newComments: [] });

    source.authored.set('ws', [authoredIn(REPO, 1, { commentCount: 1 }), authoredIn(REPO, 2)]);
    const second = await engine.pollOnce();
    expect(second.activity).toEqual({ newPrs: ['ws/repo#2'], newComments: [] });
    const third = await engine.pollOnce();
    expect(third.activity).toEqual({ newPrs: [], newComments: [] });
  });

  it('baselines only the new workspace when discovery is added to an existing explicit setup', async () => {
    config = { ...config, repositories: [REPO], discovery: DISCOVERY_OFF };
    source.prs.set('ws/repo', [makePr(1)]);
    await newEngine().pollOnce(); // the MVP behaviour: repo baselined, PR 1 known

    config = { ...config, discovery: DISCOVERY_ON };
    source.prs.set('ws/repo', [makePr(1), makePr(2)]); // PR 2 appeared after the repo baseline
    source.authored.set('other-ws', [authoredIn(OTHER_REPO, 9)]); // pre-existing, never seen
    const result = await newEngine().pollOnce();
    expect(result.activity.newPrs).toEqual(['ws/repo#2']);
  });

  it('shows a PR reachable through several sources once, with author winning over reviewer', async () => {
    config = { ...config, repositories: [REPO] };
    // Explicit list says I am only a reviewer (non-empty reviewers, I am in it) ...
    source.prs.set('ws/repo', [makePr(1, { author: ALICE, reviewers: [ME] })]);
    // ... while the authored query lists the same PR (different spelling of the key).
    source.authored.set('ws', [authoredIn({ workspace: 'WS', slug: 'Repo' }, 1)]);
    const engine = newEngine();
    await engine.pollOnce();
    const prs = engine.getSnapshots().flatMap((s) => s.prs);
    expect(prs).toHaveLength(1);
    expect(prs[0]).toMatchObject({ key: 'ws/repo#1', role: 'author' });
    expect(source.calls.filter((c) => c === 'comments:1')).toHaveLength(1);
  });

  it('drops a discovered PR once it is no longer listed', async () => {
    source.authored.set('ws', [authoredIn(REPO, 1)]);
    const engine = newEngine();
    await engine.pollOnce();
    source.authored.set('ws', []);
    await engine.pollOnce();
    expect(engine.getSnapshots().flatMap((s) => s.prs)).toEqual([]);
  });

  it('skips authored PRs that carry no destination repository', async () => {
    source.authored.set('ws', [makePr(1)]);
    const engine = newEngine();
    await engine.pollOnce();
    expect(engine.getSnapshots()).toEqual([]);
  });

  it('caches the workspace list between polls and refetches it after a reset', async () => {
    const engine = newEngine();
    await engine.pollOnce();
    await engine.pollOnce();
    expect(lister.calls).toBe(1);
    await engine.resetDiscovery(true);
    await engine.pollOnce();
    expect(lister.calls).toBe(2);
  });

  it('applies include and exclude workspace filters without refetching the list', async () => {
    const engine = newEngine();
    await engine.pollOnce();
    config = {
      ...config,
      discovery: {
        ...DISCOVERY_ON,
        includeWorkspaces: ['WS', 'other-ws'],
        excludeWorkspaces: ['other-ws'],
      },
    };
    source.calls = [];
    await engine.pollOnce();
    expect(source.calls.filter((c) => c.startsWith('authored:'))).toEqual(['authored:ws:{me}']);
    expect(lister.calls).toBe(1);
    expect(engine.getDiscoveryStatus()).toMatchObject({ workspaceCount: 2, queriedCount: 1 });
  });

  it('does not ask for workspaces when the author role is not included', async () => {
    config = { ...config, includeRoles: ['reviewer'] };
    const engine = newEngine();
    await engine.pollOnce();
    expect(lister.calls).toBe(0);
    expect(engine.getDiscoveryStatus()).toEqual({ state: 'off', reason: 'noAuthorRole' });
  });

  it('reports an account without workspaces and still polls explicit repositories', async () => {
    lister.workspaces = [];
    config = { ...config, repositories: [REPO] };
    source.prs.set('ws/repo', [makePr(1)]);
    const engine = newEngine();
    await engine.pollOnce();
    expect(engine.getDiscoveryStatus()).toMatchObject({ state: 'active', workspaceCount: 0 });
    expect(engine.getSnapshots()[0]?.prs).toHaveLength(1);
  });

  it('degrades to explicit repositories when listing workspaces is forbidden, and probes only once', async () => {
    lister.error = new ApiError('forbidden', 'denied', 403);
    config = { ...config, repositories: [REPO] };
    source.prs.set('ws/repo', [makePr(1)]);
    const engine = newEngine();
    await engine.pollOnce();
    await engine.pollOnce();
    expect(engine.getDiscoveryStatus()).toEqual({ state: 'unavailable', reason: 'missingScope' });
    expect(lister.calls).toBe(1);
    expect(engine.getSnapshots()[0]?.prs).toHaveLength(1);

    lister.error = undefined; // the user fixed the token scope
    await engine.resetDiscovery(false);
    await engine.pollOnce();
    expect(engine.getDiscoveryStatus()).toMatchObject({ state: 'active' });
  });

  it('records a failing workspace and keeps polling the others', async () => {
    source.authoredErrors.set('ws', new ApiError('notFound', 'nf', 404));
    source.authored.set('other-ws', [authoredIn(OTHER_REPO, 7)]);
    const engine = newEngine();
    await engine.pollOnce();
    const status = engine.getDiscoveryStatus();
    expect(status).toMatchObject({
      state: 'active',
      workspaceErrors: [{ slug: 'ws', kind: 'notFound' }],
    });
    expect(engine.getSnapshots().flatMap((s) => s.prs.map((p) => p.key))).toEqual([
      'other-ws/lib#7',
    ]);
  });

  it('tolerates an unexpected answer from a workspace query but not from an explicit repository', async () => {
    config = { ...config, repositories: [REPO] };
    source.prs.set('ws/repo', [makePr(1)]);
    source.authoredErrors.set('ws', new ApiError('badResponse', 'Unexpected response (400).', 400));
    const engine = newEngine();
    await engine.pollOnce();
    expect(engine.getDiscoveryStatus()).toMatchObject({
      workspaceErrors: [{ slug: 'ws', kind: 'unexpected' }],
    });
    expect(engine.getSnapshots()[0]?.prs).toHaveLength(1);

    source.errors.set('ws/repo', new ApiError('badResponse', 'Unexpected response (400).', 400));
    await expect(newEngine().pollOnce()).rejects.toMatchObject({ kind: 'badResponse' });
  });

  it('keeps a failing workspace from marking itself baselined', async () => {
    source.authoredErrors.set('ws', new ApiError('forbidden', 'denied', 403));
    await newEngine().pollOnce();
    const store = new StateStore(memento, testLogger);
    expect(store.isBaselined('workspace:ws')).toBe(false);
    expect(store.isBaselined('workspace:other-ws')).toBe(true);
  });

  it('propagates fatal errors from a workspace query and from the workspace list', async () => {
    source.authoredErrors.set('ws', new ApiError('rateLimited', 'slow down', 429));
    await expect(newEngine().pollOnce()).rejects.toMatchObject({ kind: 'rateLimited' });

    source.authoredErrors.clear();
    memento = new FakeMemento();
    lister.error = new ApiError('auth', 'bad', 401);
    await expect(newEngine().pollOnce()).rejects.toMatchObject({ kind: 'auth' });
  });

  it('ignores a workspace cache written for another account', async () => {
    await newEngine().pollOnce();
    expect(lister.calls).toBe(1);

    const otherAccount = new StateStore(memento, testLogger);
    otherAccount.setIdentity({ uuid: '{someone-else}', displayName: 'Someone Else' });
    const engine = new PollEngine(
      source,
      otherAccount,
      () => config,
      testLogger,
      new WorkspaceDirectory(lister, memento, testLogger),
    );
    await engine.pollOnce();
    expect(lister.calls).toBe(2);
  });
});

describe('PollEngine reviewer role (Q-38: list payloads omit reviewers)', () => {
  const listedWithoutReviewers = (id: number): PullRequest => {
    const pr = makePr(id, { author: ALICE });
    delete pr.reviewers;
    return pr;
  };

  it('looks up PRs whose list payload has no reviewers and shows the ones I review', async () => {
    source.prs.set('ws/repo', [listedWithoutReviewers(1), listedWithoutReviewers(2)]);
    source.details.set('ws/repo#1', makePr(1, { author: ALICE, reviewers: [ME] }));
    source.details.set('ws/repo#2', makePr(2, { author: ALICE, reviewers: [ALICE] }));
    const engine = newEngine();
    await engine.pollOnce();
    expect(engine.getSnapshots()[0]?.prs.map((p) => [p.pr.id, p.role])).toEqual([[1, 'reviewer']]);
    expect(engine.unresolvedReviewerChecks).toBe(0);
  });

  it('trusts a non-empty reviewers list for the role; participants in the list need no lookup', async () => {
    const participants = [{ user: ME, approved: true, changesRequested: false, isReviewer: true }];
    source.prs.set('ws/repo', [
      makePr(1, { author: ALICE, reviewers: [ME], participants }),
      makePr(2, { author: ALICE, reviewers: [ME] }),
    ]);
    const engine = newEngine();
    await engine.pollOnce();
    // Only PR 2 is looked up (for my approval); both are shown as reviewer PRs.
    expect(source.calls.filter((c) => c.startsWith('detail:'))).toEqual(['detail:ws/repo#2']);
    expect(engine.getSnapshots()[0]?.prs.map((p) => [p.pr.id, p.role, p.review])).toEqual([
      [1, 'reviewer', 'approved'],
      [2, 'reviewer', undefined],
    ]);
  });

  it('caches lookups until updated_on changes', async () => {
    source.prs.set('ws/repo', [listedWithoutReviewers(1)]);
    source.details.set('ws/repo#1', makePr(1, { author: ALICE, reviewers: [ME] }));
    const engine = newEngine();
    await engine.pollOnce();
    await engine.pollOnce();
    expect(source.calls.filter((c) => c === 'detail:ws/repo#1')).toHaveLength(1);

    const changed = listedWithoutReviewers(1);
    changed.updatedOn = '2026-11-05T00:00:00Z';
    source.prs.set('ws/repo', [changed]);
    source.details.set('ws/repo#1', makePr(1, { author: ALICE, reviewers: [] }));
    await engine.pollOnce();
    expect(source.calls.filter((c) => c === 'detail:ws/repo#1')).toHaveLength(2);
    expect(engine.getSnapshots()[0]?.prs).toEqual([]);
  });

  it('makes no lookups when the reviewer role is not included', async () => {
    config = { ...config, includeRoles: ['author'] };
    source.prs.set('ws/repo', [listedWithoutReviewers(1)]);
    await newEngine().pollOnce();
    expect(source.calls.some((c) => c.startsWith('detail:'))).toBe(false);
  });

  it('caps lookups per poll, reports what is pending, and finishes on later polls', async () => {
    const total = MAX_REVIEWER_LOOKUPS_PER_POLL + 5;
    const prs = Array.from({ length: total }, (_, i) => listedWithoutReviewers(i + 1));
    source.prs.set('ws/repo', prs);
    for (const pr of prs) {
      source.details.set(`ws/repo#${pr.id}`, makePr(pr.id, { author: ALICE, reviewers: [ME] }));
    }
    const engine = newEngine();
    await engine.pollOnce();
    expect(engine.getSnapshots()[0]?.prs).toHaveLength(MAX_REVIEWER_LOOKUPS_PER_POLL);
    expect(engine.unresolvedReviewerChecks).toBe(5);

    await engine.pollOnce();
    expect(engine.getSnapshots()[0]?.prs).toHaveLength(total);
    expect(engine.unresolvedReviewerChecks).toBe(0);
  });

  it('does not fail the poll on a 404 lookup, and retries it later instead of caching "not mine"', async () => {
    source.prs.set('ws/repo', [listedWithoutReviewers(1)]);
    source.details.set('ws/repo#1', makePr(1, { author: ALICE, reviewers: [ME] }));
    const lookup = vi.spyOn(source, 'getPullRequest');
    lookup.mockRejectedValueOnce(new ApiError('notFound', 'gone', 404));
    let clock = new Date('2026-11-30T10:00:00Z');
    const engine = new PollEngine(
      source,
      new StateStore(memento, testLogger),
      () => config,
      testLogger,
      new WorkspaceDirectory(lister, memento, testLogger),
      () => clock,
    );

    await engine.pollOnce();
    expect(engine.getSnapshots()[0]?.prs).toEqual([]);
    expect(engine.unresolvedReviewerChecks).toBe(1);
    expect(testLogger.lines.some((l) => l.startsWith('WARN Lookup for ws/repo#1'))).toBe(true);
    expect(engine.getSourceReports()[0]).toMatchObject({ lookups: 1, lookupFailures: 1 });

    // Not due yet: no new request.
    await engine.pollOnce();
    expect(lookup).toHaveBeenCalledTimes(1);

    // Due: the PR did not change, but the lookup is retried and now succeeds.
    clock = new Date(clock.getTime() + REVIEWER_LOOKUP_RETRY_MS + 1);
    await engine.pollOnce();
    expect(lookup).toHaveBeenCalledTimes(2);
    expect(engine.getSnapshots()[0]?.prs.map((p) => p.role)).toEqual(['reviewer']);
    expect(engine.unresolvedReviewerChecks).toBe(0);
  });

  it('treats a lookup response without a reviewers field as no answer, not as "not mine"', async () => {
    source.prs.set('ws/repo', [listedWithoutReviewers(1)]);
    source.details.set('ws/repo#1', listedWithoutReviewers(1));
    const engine = newEngine();
    await engine.pollOnce();
    expect(engine.unresolvedReviewerChecks).toBe(1);
  });

  it('propagates fatal errors from a lookup', async () => {
    source.prs.set('ws/repo', [listedWithoutReviewers(1)]);
    vi.spyOn(source, 'getPullRequest').mockRejectedValue(new ApiError('rateLimited', 'slow', 429));
    await expect(newEngine().pollOnce()).rejects.toMatchObject({ kind: 'rateLimited' });
  });

  it('matches me as reviewer despite uuid brace/case differences or via account id', async () => {
    source.prs.set('ws/repo', [listedWithoutReviewers(1), listedWithoutReviewers(2)]);
    source.details.set(
      'ws/repo#1',
      makePr(1, {
        author: ALICE,
        reviewers: [{ uuid: ME.uuid.toUpperCase().slice(1, -1), displayName: 'Me' }],
      }),
    );
    source.details.set(
      'ws/repo#2',
      makePr(2, {
        author: ALICE,
        reviewers: [{ uuid: '{renamed}', displayName: 'Me', accountId: 'acc-1' }],
      }),
    );
    vi.spyOn(source, 'getCurrentUser').mockResolvedValue({ ...ME, accountId: 'acc-1' });
    const engine = newEngine();
    await engine.pollOnce();
    expect(engine.getSnapshots()[0]?.prs.map((p) => p.pr.id)).toEqual([1, 2]);
  });
});

describe('PollEngine source reports and diagnostics log', () => {
  it('records classification counts and lookups per source, and logs them', async () => {
    const withoutReviewers = makePr(3, { author: ALICE });
    delete withoutReviewers.reviewers;
    source.prs.set('ws/repo', [
      makePr(1), // mine
      makePr(2, { author: ALICE, reviewers: [ALICE] }), // not mine (list is authoritative)
      withoutReviewers, // needs a lookup
      makePr(4, { author: ALICE, reviewers: [ME] }), // reviewer from the list
    ]);
    source.details.set('ws/repo#3', makePr(3, { author: ALICE, reviewers: [ME] }));
    const engine = newEngine();
    await engine.pollOnce();
    expect(engine.getSourceReports()).toEqual([
      {
        scope: 'ws/repo',
        kind: 'repo',
        outcome: 'ok',
        listed: 4,
        asAuthor: 1,
        asReviewer: 1,
        needsLookup: 1,
        filteredOut: 1,
        lookups: 2, // PR 3 (role) and PR 4 (my approval)
        lookupFailures: 0,
      },
    ]);
    const lines = testLogger.lines.join('\n');
    expect(lines).toContain(
      'Source ws/repo (repo): ok, listed=4, author=1, reviewer=1, needsLookup=1, filteredOut=1, lookups=2, lookupFailures=0',
    );
    expect(lines).toContain('Reviewer lookups: made=2, cached=0, reviewer=2, notReviewer=0');
  });

  it('records a 404 source with status and message, and warns', async () => {
    source.errors.set('ws/repo', new ApiError('notFound', 'Not found (404). Check it.', 404));
    const engine = newEngine();
    await engine.pollOnce();
    expect(engine.getSourceReports()[0]).toMatchObject({
      outcome: 'notFound',
      httpStatus: 404,
      message: 'Not found (404). Check it.',
      listed: 0,
    });
    expect(engine.getSnapshots()[0]?.error).toEqual({
      kind: 'notFound',
      status: 404,
      message: 'Not found (404). Check it.',
    });
    expect(testLogger.lines).toContain(
      'WARN Source ws/repo failed: notFound (HTTP 404): Not found (404). Check it.',
    );
  });

  it('counts roles excluded by includeRoles as filtered out and makes no lookups', async () => {
    config = { ...config, includeRoles: ['author'] };
    const unknown = makePr(1, { author: ALICE });
    delete unknown.reviewers;
    source.prs.set('ws/repo', [unknown]);
    const engine = newEngine();
    await engine.pollOnce();
    expect(engine.getSourceReports()[0]).toMatchObject({
      listed: 1,
      filteredOut: 1,
      needsLookup: 0,
    });
  });
});

describe('PollEngine approval state and merge readiness', () => {
  const RIKAI = { uuid: '{rikai}', displayName: 'Rikai Thoan', nickname: 'Rikai.Thoan' };
  const BOB = { uuid: '{bob}', displayName: 'Bob' };
  const approved = (user: typeof ME, state = true) => ({
    user,
    approved: state,
    changesRequested: false,
    isReviewer: true,
  });
  const POLICY: PollConfig['mergePolicy'] = {
    enabled: true,
    requiredOnlyWhenReviewer: false,
    rule: { minApprovals: 2, requiredApprovers: ['rikai.thoan'], anyOf: [] },
    overrides: [],
  };
  let clock: Date;

  function engineWithClock(): PollEngine {
    clock = new Date('2026-11-30T10:00:00Z');
    return new PollEngine(
      source,
      new StateStore(memento, testLogger),
      () => config,
      testLogger,
      new WorkspaceDirectory(lister, memento, testLogger),
      () => clock,
    );
  }
  const later = (ms: number): void => {
    clock = new Date(clock.getTime() + ms);
  };
  const listedReviewing = (id: number): PullRequest =>
    makePr(id, { author: ALICE, reviewers: [ME] });

  it('reads my approval from the lookup: approved, not yet, or unknown without participants', async () => {
    source.prs.set('ws/repo', [listedReviewing(1), listedReviewing(2), listedReviewing(3)]);
    source.details.set(
      'ws/repo#1',
      makePr(1, {
        author: ALICE,
        reviewers: [ME, BOB],
        participants: [approved(ME), approved(BOB, false)],
      }),
    );
    source.details.set(
      'ws/repo#2',
      makePr(2, { author: ALICE, reviewers: [ME, BOB], participants: [approved(BOB)] }),
    );
    source.details.set('ws/repo#3', makePr(3, { author: ALICE, reviewers: [ME] }));
    const engine = newEngine();
    await engine.pollOnce();
    expect(engine.getSnapshots()[0]?.prs.map((p) => [p.pr.id, p.review])).toEqual([
      [1, 'approved'],
      [2, 'pending'],
      [3, undefined],
    ]);
    expect(engine.unresolvedReviewerChecks).toBe(0); // unknown approval does not hide the PR
  });

  it('reports changes requested', async () => {
    source.prs.set('ws/repo', [listedReviewing(1)]);
    source.details.set(
      'ws/repo#1',
      makePr(1, {
        author: ALICE,
        reviewers: [ME],
        participants: [{ user: ME, approved: false, changesRequested: true, isReviewer: true }],
      }),
    );
    const engine = newEngine();
    await engine.pollOnce();
    expect(engine.getSnapshots()[0]?.prs[0]?.review).toBe('changesRequested');
  });

  it('caches the approval per updated_on but refetches it after the refresh interval', async () => {
    source.prs.set('ws/repo', [listedReviewing(1)]);
    const detail = (participants: ReturnType<typeof approved>[]) =>
      makePr(1, { author: ALICE, reviewers: [ME, BOB], participants });
    source.details.set('ws/repo#1', detail([approved(BOB), approved(ME, false)]));
    const engine = engineWithClock();
    await engine.pollOnce();
    expect(engine.getSnapshots()[0]?.prs[0]?.review).toBe('pending');

    source.details.set('ws/repo#1', detail([approved(BOB), approved(ME)]));
    later(REFRESH_MS - 1000);
    await engine.pollOnce();
    expect(engine.getSnapshots()[0]?.prs[0]?.review).toBe('pending'); // cached
    expect(source.calls.filter((c) => c === 'detail:ws/repo#1')).toHaveLength(1);

    later(2000); // approved on Bitbucket without updated_on moving
    await engine.pollOnce();
    expect(engine.getSnapshots()[0]?.prs[0]?.review).toBe('approved');
    expect(source.calls.filter((c) => c === 'detail:ws/repo#1')).toHaveLength(2);
  });

  it('keeps the earlier approval when a periodic refresh fails, and retries soon', async () => {
    source.prs.set('ws/repo', [listedReviewing(1)]);
    source.details.set(
      'ws/repo#1',
      makePr(1, { author: ALICE, reviewers: [ME], participants: [approved(ME)] }),
    );
    const engine = engineWithClock();
    await engine.pollOnce();
    vi.spyOn(source, 'getPullRequest').mockRejectedValueOnce(new ApiError('forbidden', 'no', 403));
    later(REFRESH_MS + 1);
    await engine.pollOnce();
    expect(engine.getSnapshots()[0]?.prs[0]?.review).toBe('approved');
    expect(engine.unresolvedReviewerChecks).toBe(0);
  });

  it('turns my approval unknown (never green) once refreshes kept failing, but keeps the PR', async () => {
    source.prs.set('ws/repo', [listedReviewing(1)]);
    source.details.set(
      'ws/repo#1',
      makePr(1, { author: ALICE, reviewers: [ME], participants: [approved(ME)] }),
    );
    const engine = engineWithClock();
    await engine.pollOnce();
    vi.spyOn(source, 'getPullRequest').mockRejectedValue(new ApiError('forbidden', 'no', 403));
    for (let i = 0; i < STALE_ANSWER_INTERVALS; i += 1) {
      later(REFRESH_MS + 1);
      await engine.pollOnce();
    }
    expect(engine.getSnapshots()[0]?.prs.map((p) => [p.pr.id, p.review])).toEqual([[1, undefined]]);
  });

  it('refreshes approvals on expireStatus before the interval is over', async () => {
    source.prs.set('ws/repo', [listedReviewing(1)]);
    const detail = (participants: ReturnType<typeof approved>[]) =>
      makePr(1, { author: ALICE, reviewers: [ME], participants });
    source.details.set('ws/repo#1', detail([approved(ME, false)]));
    const engine = engineWithClock();
    await engine.pollOnce();
    source.details.set('ws/repo#1', detail([approved(ME)]));
    later(60_000);
    await engine.pollOnce();
    expect(engine.getSnapshots()[0]?.prs[0]?.review).toBe('pending');
    engine.expireStatus(0); // manual refresh
    await engine.pollOnce();
    expect(engine.getSnapshots()[0]?.prs[0]?.review).toBe('approved');
  });

  it('shows a reviewer PR without a state when its lookup fails, instead of hiding it', async () => {
    source.prs.set('ws/repo', [listedReviewing(1)]);
    vi.spyOn(source, 'getPullRequest').mockRejectedValue(new ApiError('notFound', 'gone', 404));
    const engine = newEngine();
    await engine.pollOnce();
    expect(engine.getSnapshots()[0]?.prs.map((p) => [p.pr.id, p.review])).toEqual([[1, undefined]]);
    expect(engine.unresolvedReviewerChecks).toBe(0);
  });

  it('judges my authored PR merge-ready: required approver plus one other, not me or the author', async () => {
    config = { ...config, mergePolicy: POLICY };
    source.prs.set('ws/repo', [makePr(1), makePr(2), makePr(3)]);
    const withParticipants = (id: number, participants: ReturnType<typeof approved>[]) =>
      source.details.set(`ws/repo#${id}`, makePr(id, { reviewers: [RIKAI, BOB], participants }));
    withParticipants(1, [approved(RIKAI), approved(BOB), approved(ME)]);
    withParticipants(2, [approved(RIKAI), approved(BOB, false)]); // nobody else approved
    withParticipants(3, [approved(BOB), approved(RIKAI, false)]); // required approver missing
    const engine = newEngine();
    await engine.pollOnce();
    expect(engine.getSnapshots()[0]?.prs.map((p) => [p.pr.id, p.mergeReadiness?.ready])).toEqual([
      [1, true],
      [2, false],
      [3, false],
    ]);
    expect(engine.getSnapshots()[0]?.prs[2]?.mergeReadiness).toMatchObject({
      missingRequired: ['rikai.thoan'],
      approvals: 1,
    });
  });

  it('makes no lookup for authored PRs when the merge-ready rule is off', async () => {
    source.prs.set('ws/repo', [makePr(1)]);
    const engine = newEngine();
    await engine.pollOnce();
    expect(source.calls.some((c) => c.startsWith('detail:'))).toBe(false);
    expect(engine.getSnapshots()[0]?.prs[0]?.mergeReadiness).toBeUndefined();
  });

  it('shows an authored PR without readiness when participants are unavailable', async () => {
    config = { ...config, mergePolicy: POLICY };
    source.prs.set('ws/repo', [makePr(1)]);
    source.details.set('ws/repo#1', makePr(1)); // no participants
    const engine = newEngine();
    await engine.pollOnce();
    expect(engine.getSnapshots()[0]?.prs).toHaveLength(1);
    expect(engine.getSnapshots()[0]?.prs[0]?.mergeReadiness).toBeUndefined();
  });
});

describe('PollEngine merge-ready rules, alerts and known people', () => {
  const RIKAI = { uuid: '{rikai}', displayName: 'Rikai Thoan', nickname: 'Rikai.Thoan' };
  const BOB = { uuid: '{bob}', displayName: 'Bob' };
  const OTHER: RepoRef = { workspace: 'other', slug: 'repo2' };
  const part = (user: typeof ME, approved: boolean, changesRequested = false) => ({
    user,
    approved,
    changesRequested,
    isReviewer: true,
  });
  const POLICY: PollConfig['mergePolicy'] = {
    enabled: true,
    requiredOnlyWhenReviewer: false,
    rule: { minApprovals: 2, requiredApprovers: ['rikai.thoan'], anyOf: [] },
    overrides: [],
  };
  const KEY1 = 'ws/repo#1';
  let clock: Date;

  function engineWithClock(): PollEngine {
    clock = new Date('2026-11-30T10:00:00Z');
    return new PollEngine(
      source,
      new StateStore(memento, testLogger),
      () => config,
      testLogger,
      new WorkspaceDirectory(lister, memento, testLogger),
      () => clock,
    );
  }
  /** The next poll asks Bitbucket again for approvals and conflicts. */
  async function pollFresh(engine: PollEngine): Promise<string[]> {
    clock = new Date(clock.getTime() + 60_000);
    engine.expireStatus(0);
    return (await engine.pollOnce()).mergeReady;
  }
  const setApprovals = (participants: ReturnType<typeof part>[]): void => {
    source.details.set(KEY1, makePr(1, { reviewers: [RIKAI, BOB], participants }));
  };

  beforeEach(() => {
    config = { ...config, mergePolicy: POLICY };
    source.prs.set('ws/repo', [makePr(1)]);
    source.conflicts.set(KEY1, 'clean');
  });

  it('applies the first matching per-repository rule and attaches the rule in force', async () => {
    config = {
      ...config,
      repositories: [REPO, OTHER],
      mergePolicy: {
        ...POLICY,
        overrides: [
          { repo: 'ws/*', minApprovals: 1, requiredApprovers: [], anyOf: ['Bob'] },
          { repo: '*/*', minApprovals: 5, requiredApprovers: [], anyOf: [] },
        ],
      },
    };
    source.prs.set('other/repo2', [makePr(1)]);
    source.details.set('ws/repo#1', makePr(1, { participants: [part(BOB, true)] }));
    source.details.set('other/repo2#1', makePr(1, { participants: [part(RIKAI, true)] }));
    const engine = engineWithClock();
    await engine.pollOnce();
    const byRepo = Object.fromEntries(
      engine.getSnapshots().map((s) => [s.repo.workspace, s.prs[0]]),
    );
    expect(byRepo['ws']?.mergeRule).toMatchObject({
      minApprovals: 1,
      requiredApprovers: [],
      anyOf: ['Bob'],
    });
    expect(byRepo['ws']?.mergeReadiness?.ready).toBe(true);
    expect(byRepo['other']?.mergeRule?.minApprovals).toBe(5);
    expect(byRepo['other']?.mergeReadiness).toMatchObject({ ready: false, approvals: 1 });
  });

  it('uses the global rule where no override matches, and makes no lookup where one turns the rule off', async () => {
    config = {
      ...config,
      repositories: [REPO, OTHER],
      mergePolicy: {
        ...POLICY,
        overrides: [{ repo: 'other/*', minApprovals: 0, requiredApprovers: [], anyOf: [] }],
      },
    };
    source.prs.set('other/repo2', [makePr(1)]);
    setApprovals([part(RIKAI, true), part(BOB, true)]);
    const engine = engineWithClock();
    await engine.pollOnce();
    expect(source.calls.filter((c) => c.startsWith('detail:'))).toEqual(['detail:ws/repo#1']);
    const other = engine.getSnapshots().find((s) => s.repo.workspace === 'other')?.prs[0];
    expect(other).toBeDefined();
    expect(other).not.toHaveProperty('mergeRule');
    expect(other).not.toHaveProperty('mergeReadiness');
    expect(engine.getSnapshots().find((s) => s.repo.workspace === 'ws')?.prs[0]?.mergeRule).toEqual(
      POLICY.rule,
    );
  });

  it('does not announce a PR that is already merge-ready when first seen', async () => {
    setApprovals([part(RIKAI, true), part(BOB, true)]);
    const engine = engineWithClock();
    expect((await engine.pollOnce()).mergeReady).toEqual([]);
    expect(await pollFresh(engine)).toEqual([]);
  });

  it('announces the PR once when it becomes ready, and again only after it stopped being ready', async () => {
    setApprovals([part(RIKAI, true), part(BOB, false)]);
    const engine = engineWithClock();
    expect((await engine.pollOnce()).mergeReady).toEqual([]); // judged not ready: armed

    setApprovals([part(RIKAI, true), part(BOB, true)]);
    expect(await pollFresh(engine)).toEqual([KEY1]);
    expect(await pollFresh(engine)).toEqual([]); // same approvals: not repeated

    setApprovals([part(RIKAI, true), part(BOB, false, true)]); // changes requested
    expect(await pollFresh(engine)).toEqual([]);
    setApprovals([part(RIKAI, true), part(BOB, true)]); // same approvers again
    expect(await pollFresh(engine)).toEqual([KEY1]);
  });

  it('does not repeat after a restart: the mark is persisted', async () => {
    setApprovals([part(RIKAI, true), part(BOB, false)]);
    const engine = engineWithClock();
    await engine.pollOnce();
    setApprovals([part(RIKAI, true), part(BOB, true)]);
    expect(await pollFresh(engine)).toEqual([KEY1]);

    const restarted = engineWithClock(); // same storage, fresh memory
    expect((await restarted.pollOnce()).mergeReady).toEqual([]);
    setApprovals([part(RIKAI, true), part(BOB, false)]);
    expect(await pollFresh(restarted)).toEqual([]);
    setApprovals([part(RIKAI, true), part(BOB, true)]);
    expect(await pollFresh(restarted)).toEqual([KEY1]);
  });

  it('re-arms on a conflict and never announces while the conflict state is unknown', async () => {
    setApprovals([part(RIKAI, true), part(BOB, true)]);
    const engine = engineWithClock();
    await engine.pollOnce(); // ready at first sight: baselined
    source.conflicts.set(KEY1, 'conflicts');
    expect(await pollFresh(engine)).toEqual([]); // not ready: armed
    source.conflicts.set(KEY1, 'clean');
    expect(await pollFresh(engine)).toEqual([KEY1]);
  });

  it('does not announce a draft, nor when approvals could not be read', async () => {
    source.prs.set('ws/repo', [makePr(1, { draft: true })]);
    setApprovals([part(RIKAI, true), part(BOB, false)]);
    const engine = engineWithClock();
    await engine.pollOnce();
    setApprovals([part(RIKAI, true), part(BOB, true)]);
    expect(await pollFresh(engine)).toEqual([]);

    source.details.set(KEY1, makePr(1)); // no participants: unknown
    expect(await pollFresh(engine)).toEqual([]);
  });

  it('announces nothing when merge-ready is off', async () => {
    config = { ...config, mergePolicy: { ...POLICY, enabled: false } };
    setApprovals([part(RIKAI, true), part(BOB, true)]);
    const engine = engineWithClock();
    expect((await engine.pollOnce()).mergeReady).toEqual([]);
    expect(await pollFresh(engine)).toEqual([]);
  });

  it('lists the people seen on tracked PRs, without me', async () => {
    setApprovals([part(RIKAI, true), part(BOB, false), part(ME, false)]);
    const engine = engineWithClock();
    await engine.pollOnce();
    expect(engine.getKnownPeople().map((p) => p.identifier)).toEqual(['Bob', 'Rikai.Thoan']);
  });
});

describe('PollEngine conflict checks', () => {
  let clock: Date;
  function engineWithClock(): PollEngine {
    clock = new Date('2026-11-30T10:00:00Z');
    return new PollEngine(
      source,
      new StateStore(memento, testLogger),
      () => config,
      testLogger,
      new WorkspaceDirectory(lister, memento, testLogger),
      () => clock,
    );
  }
  const conflictCalls = (): string[] => source.calls.filter((c) => c.startsWith('conflict:'));

  it('checks only my authored PRs and records conflicts, clean and unknown separately', async () => {
    source.prs.set('ws/repo', [
      makePr(1),
      makePr(2),
      makePr(3),
      makePr(4, { author: ALICE, reviewers: [ME] }),
    ]);
    source.conflicts.set('ws/repo#1', 'conflicts');
    source.conflicts.set('ws/repo#2', 'clean');
    source.conflicts.set('ws/repo#3', undefined);
    const engine = newEngine();
    await engine.pollOnce();
    expect(engine.getSnapshots()[0]?.prs.map((p) => [p.pr.id, p.conflict])).toEqual([
      [1, 'conflicts'],
      [2, 'clean'],
      [3, undefined],
      [4, undefined],
    ]);
    expect(conflictCalls()).toEqual([
      'conflict:ws/repo#1',
      'conflict:ws/repo#2',
      'conflict:ws/repo#3',
    ]);
  });

  it('caches per updated_on, refetches after the refresh interval, and on a changed PR', async () => {
    source.prs.set('ws/repo', [makePr(1)]);
    source.conflicts.set('ws/repo#1', 'clean');
    const engine = engineWithClock();
    await engine.pollOnce();
    later(REFRESH_MS - 1000);
    await engine.pollOnce();
    expect(conflictCalls()).toHaveLength(1);

    source.conflicts.set('ws/repo#1', 'conflicts'); // the destination moved
    later(2000);
    await engine.pollOnce();
    expect(conflictCalls()).toHaveLength(2);
    expect(engine.getSnapshots()[0]?.prs[0]?.conflict).toBe('conflicts');

    source.prs.set('ws/repo', [makePr(1, { updatedOn: '2026-12-01T00:00:00Z' })]);
    source.conflicts.set('ws/repo#1', 'clean'); // the author pushed a fix
    await engine.pollOnce();
    expect(conflictCalls()).toHaveLength(3);
    expect(engine.getSnapshots()[0]?.prs[0]?.conflict).toBe('clean');
  });

  function later(ms: number): void {
    clock = new Date(clock.getTime() + ms);
  }

  it('degrades to unknown on 403/404/5xx/429 without failing the poll, and retries later', async () => {
    source.prs.set('ws/repo', [makePr(1), makePr(2)]);
    source.conflicts.set('ws/repo#1', 'conflicts');
    source.conflictErrors.set('ws/repo#1', new ApiError('rateLimited', 'slow', 429));
    const engine = engineWithClock();
    await engine.pollOnce();
    expect(engine.getSnapshots()[0]?.prs.map((p) => p.conflict)).toEqual([undefined, undefined]);
    expect(conflictCalls()).toEqual(['conflict:ws/repo#1']); // stops after a 429

    source.conflictErrors.clear();
    later(REVIEWER_LOOKUP_RETRY_MS + 1);
    await engine.pollOnce();
    expect(engine.getSnapshots()[0]?.prs[0]?.conflict).toBe('conflicts');
    for (const kind of ['forbidden', 'notFound', 'server', 'badResponse'] as const) {
      source.conflictErrors.set('ws/repo#1', new ApiError(kind, 'x', 500));
      later(REFRESH_MS + 1);
      await engine.pollOnce();
      // A failed refresh of the same version keeps the earlier answer for a while.
      expect(engine.getSnapshots()[0]?.prs[0]?.conflict).toBe('conflicts');
      source.conflictErrors.clear();
      later(REFRESH_MS + 1);
      await engine.pollOnce(); // a successful refresh resets the clock
    }
  });

  it('turns an answer unknown once refreshes kept failing for several intervals', async () => {
    source.prs.set('ws/repo', [makePr(1)]);
    source.conflicts.set('ws/repo#1', 'conflicts');
    const engine = engineWithClock();
    await engine.pollOnce();
    source.conflictErrors.set('ws/repo#1', new ApiError('server', 'down', 503));
    for (let i = 0; i < STALE_ANSWER_INTERVALS; i += 1) {
      later(REFRESH_MS + 1);
      await engine.pollOnce();
    }
    expect(engine.getSnapshots()[0]?.prs[0]?.conflict).toBeUndefined();
  });

  it('asks again on expireStatus (manual refresh, reveal) only for answers older than the minimum age', async () => {
    source.prs.set('ws/repo', [makePr(1)]);
    source.conflicts.set('ws/repo#1', 'clean');
    const engine = engineWithClock();
    await engine.pollOnce();
    later(60_000);
    engine.expireStatus(2 * 60_000); // answer is 1 min old: stays
    await engine.pollOnce();
    expect(conflictCalls()).toHaveLength(1);
    source.conflicts.set('ws/repo#1', 'conflicts');
    later(2 * 60_000);
    engine.expireStatus(2 * 60_000); // now 3 min old: asked again
    await engine.pollOnce();
    expect(conflictCalls()).toHaveLength(2);
    expect(engine.getSnapshots()[0]?.prs[0]?.conflict).toBe('conflicts');
    later(1000);
    engine.expireStatus(0); // manual refresh: always
    await engine.pollOnce();
    expect(conflictCalls()).toHaveLength(3);
  });

  it('makes no conflict, participants or approval request when status dots are off', async () => {
    config = {
      ...config,
      statusDots: { ...STATUS_DOTS, enabled: false },
      mergePolicy: { ...POLICY_ON, rule: { ...POLICY_ON.rule, requiredApprovers: ['x'] } },
    };
    source.prs.set('ws/repo', [makePr(1), makePr(2, { author: ALICE, reviewers: [ME] })]);
    const engine = newEngine();
    await engine.pollOnce();
    expect(source.calls.filter((c) => /^(conflict|detail):/.test(c))).toEqual([]);
    expect(engine.getSnapshots()[0]?.prs.map((p) => p.pr.id)).toEqual([1, 2]);
  });

  it('still checks conflicts but not authored approvals when only the merge-ready rule is off', async () => {
    source.prs.set('ws/repo', [makePr(1)]);
    source.conflicts.set('ws/repo#1', 'conflicts');
    const engine = newEngine(); // NO_MERGE_POLICY: rule off
    await engine.pollOnce();
    expect(conflictCalls()).toHaveLength(1);
    expect(source.calls.some((c) => c.startsWith('detail:'))).toBe(false);
  });

  it('does not claim a conflict state for a PR whose first check fails', async () => {
    source.prs.set('ws/repo', [makePr(1)]);
    source.conflictErrors.set('ws/repo#1', new ApiError('server', 'boom', 500));
    const engine = newEngine();
    await engine.pollOnce();
    expect(engine.getSnapshots()[0]?.prs[0]?.conflict).toBeUndefined();
  });

  it('propagates authentication and network errors', async () => {
    source.prs.set('ws/repo', [makePr(1)]);
    source.conflictErrors.set('ws/repo#1', new ApiError('auth', 'bad', 401));
    await expect(newEngine().pollOnce()).rejects.toMatchObject({ kind: 'auth' });
  });

  it('caps checks per poll and finishes on later polls', async () => {
    const total = MAX_CONFLICT_CHECKS_PER_POLL + 3;
    source.prs.set(
      'ws/repo',
      Array.from({ length: total }, (_, i) => makePr(i + 1)),
    );
    for (let i = 1; i <= total; i += 1) {
      source.conflicts.set(`ws/repo#${i}`, 'clean');
    }
    const engine = newEngine();
    await engine.pollOnce();
    expect(conflictCalls()).toHaveLength(MAX_CONFLICT_CHECKS_PER_POLL);
    await engine.pollOnce();
    expect(conflictCalls()).toHaveLength(total);
    expect(engine.getSnapshots()[0]?.prs.every((p) => p.conflict === 'clean')).toBe(true);
  });
});

describe('PollEngine: green when I approved (screenshot scenario #260, end to end)', () => {
  const RIKAI = { uuid: '{rikai}', displayName: 'RIKAI.Thoan' };
  let clock: Date;
  let store: StateStore;
  let engine: PollEngine;

  const participant = (user: typeof ME, approved = true) => ({
    user,
    approved,
    changesRequested: false,
    isReviewer: true,
  });
  /** The list payload: reviewers but no participants (lists omit them), so a lookup is needed. */
  const listed = (updatedOn: string, commentCount = 0) =>
    makePr(260, { author: ALICE, reviewers: [ME, RIKAI], updatedOn, commentCount });
  /** What Bitbucket answers (the PR by id) when the poll looks it up. */
  const serve = (updatedOn: string, commentCount: number, myApproval = true): void => {
    source.prs.set('ws/repo', [listed(updatedOn, commentCount)]);
    source.details.set(
      'ws/repo#260',
      makePr(260, {
        author: ALICE,
        reviewers: [ME, RIKAI],
        participants: [participant(RIKAI), participant(ME, myApproval)],
        updatedOn,
        commentCount,
      }),
    );
  };
  const myComment = makeComment(1, { author: ME, createdOn: '2026-11-20T09:59:00+00:00' });
  const theirComment = (createdOn: string) =>
    makeComment(2, { author: RIKAI, createdOn, text: 'Looks good. No issues found. Approved' });

  beforeEach(() => {
    clock = new Date('2026-11-20T08:00:00Z');
    store = new StateStore(memento, testLogger);
    engine = new PollEngine(
      source,
      store,
      () => config,
      testLogger,
      new WorkspaceDirectory(lister, memento, testLogger),
      () => clock,
    );
  });

  /** Poll 1 baselines the PR without comments; poll 2 brings the two comments of the screenshot. */
  async function pollWithComments(
    theirCreatedOn: string,
  ): Promise<{ node: Extract<TreeNode, { type: 'pr' }>; lines: string[] }> {
    serve('2026-11-20T08:00:00Z', 0);
    await engine.pollOnce();
    clock = new Date('2026-11-20T11:30:00Z');
    serve('2026-11-20T11:00:00Z', 2);
    source.comments.set('ws/repo#260', [myComment, theirComment(theirCreatedOn)]);
    await engine.pollOnce();
    const tree = buildTree({
      signedIn: true,
      hasSources: true,
      polledOnce: true,
      snapshots: engine.getSnapshots(),
      read: store,
      hideResolved: false,
      isLinked: () => false,
    });
    const node = tree
      .flatMap((n) => n.children ?? [])
      .find((n): n is Extract<TreeNode, { type: 'pr' }> => n.type === 'pr');
    if (!node) {
      throw new Error('no PR node');
    }
    return { node, lines: (node.tooltip ?? '').split('\n') };
  }

  it('looks up my approval for the reviewer PR and finds it approved', async () => {
    serve('2026-11-01T00:00:00Z', 0);
    await engine.pollOnce();
    expect(source.calls).toContain('detail:ws/repo#260');
    expect(engine.getSnapshots()[0]?.prs[0]).toMatchObject({
      role: 'reviewer',
      review: 'approved',
    });
  });

  it.each([
    ['before my approval', '2026-11-20T09:00:00+00:00'],
    ['after my approval', '2026-11-20T10:30:00+00:00'],
  ])('is green when the other reviewer commented %s', async (_label, createdOn) => {
    const { node, lines } = await pollWithComments(createdOn);
    expect(store.isCommentUnread('ws/repo#260', 2)).toBe(true); // still unread
    expect(store.isCommentUnread('ws/repo#260', 1)).toBe(false); // mine is never unread
    expect(store.unreadTotal(['ws/repo#260'])).toBe(1); // badge count unchanged
    expect(node.status).toBe('green');
    expect(lines).toContain('Green dot - you approved; 1 unread comment not counted');
  });

  it('still reports the comment as new activity (notifications are unchanged)', async () => {
    serve('2026-11-20T08:00:00Z', 0);
    await engine.pollOnce();
    serve('2026-11-20T11:00:00Z', 2);
    source.comments.set('ws/repo#260', [myComment, theirComment('2026-11-20T10:30:00+00:00')]);
    const result = await engine.pollOnce();
    expect(result.activity.newComments).toEqual([{ prKey: 'ws/repo#260', commentId: 2 }]);
  });

  it('reads my state as pending when I have not approved (so no green)', async () => {
    serve('2026-11-20T08:00:00Z', 0, false);
    await engine.pollOnce();
    serve('2026-11-20T11:00:00Z', 2, false);
    source.comments.set('ws/repo#260', [theirComment('2026-11-20T09:00:00+00:00')]);
    await engine.pollOnce();
    expect(engine.getSnapshots()[0]?.prs[0]?.review).toBe('pending');
  });

  it('shows a reviewer PR whose lookup failed with unknown review state (never green)', async () => {
    source.prs.set('ws/repo', [listed('2026-11-20T08:00:00Z')]);
    vi.spyOn(source, 'getPullRequest').mockRejectedValue(new ApiError('notFound', 'gone', 404));
    await engine.pollOnce();
    const snap = engine.getSnapshots()[0]?.prs[0];
    expect(snap).toMatchObject({ role: 'reviewer' });
    expect(snap?.review).toBeUndefined();
  });

  it('turns my approval unknown (never green) once refreshes kept failing', async () => {
    serve('2026-11-20T08:00:00Z', 0);
    await engine.pollOnce();
    vi.spyOn(source, 'getPullRequest').mockRejectedValue(new ApiError('forbidden', 'no', 403));
    for (let i = 0; i < STALE_ANSWER_INTERVALS; i += 1) {
      clock = new Date(clock.getTime() + REFRESH_MS + 1);
      await engine.pollOnce();
    }
    expect(engine.getSnapshots()[0]?.prs[0]?.review).toBeUndefined();
  });
});
