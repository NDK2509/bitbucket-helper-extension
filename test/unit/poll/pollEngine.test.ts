import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../../src/api/errors';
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
  MAX_REVIEWER_LOOKUPS_PER_POLL,
  PollEngine,
  REVIEWER_LOOKUP_RETRY_MS,
} from '../../../src/poll/pollEngine';
import type { PollConfig, PollSource } from '../../../src/poll/pollEngine';
import { StateStore } from '../../../src/state/stateStore';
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

  it('trusts a non-empty reviewers list without a lookup', async () => {
    source.prs.set('ws/repo', [makePr(1, { author: ALICE, reviewers: [ME] })]);
    await newEngine().pollOnce();
    expect(source.calls.some((c) => c.startsWith('detail:'))).toBe(false);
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
    expect(testLogger.lines.some((l) => l.startsWith('WARN Reviewer lookup for ws/repo#1'))).toBe(
      true,
    );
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
        lookups: 1,
        lookupFailures: 0,
      },
    ]);
    const lines = testLogger.lines.join('\n');
    expect(lines).toContain(
      'Source ws/repo (repo): ok, listed=4, author=1, reviewer=1, needsLookup=1, filteredOut=1, lookups=1, lookupFailures=0',
    );
    expect(lines).toContain('Reviewer lookups: made=1, cached=0, reviewer=1, notReviewer=0');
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
