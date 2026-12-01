import { beforeEach, describe, expect, it } from 'vitest';
import { STATE_KEY, StateStore } from '../../../src/state/stateStore';
import { FakeMemento, ME, testLogger } from '../helpers';

const NOW = new Date('2026-11-30T12:00:00Z');
const REPO = 'ws/repo';

let memento: FakeMemento;
let store: StateStore;

beforeEach(() => {
  memento = new FakeMemento();
  store = new StateStore(memento, testLogger);
  store.setIdentity(ME);
});

const observed = (
  key: string,
  ids: { id: number; authorUuid?: string }[] = [],
  count = ids.length,
) => ({
  key,
  updatedOn: 't1',
  commentCount: count,
  comments: ids,
});

describe('StateStore.recordPoll', () => {
  it('baselines everything as read on the first poll of a repository', () => {
    const activity = store.recordPoll(REPO, [observed('ws/repo#1', [{ id: 10 }])], NOW);
    expect(activity).toEqual({ newPrs: [], newComments: [] });
    expect(store.unreadTotal()).toBe(0);
    expect(store.isBaselined(REPO)).toBe(true);
  });

  it('reports a later comment as new exactly once', () => {
    store.recordPoll(REPO, [observed('ws/repo#1', [{ id: 10 }])], NOW);
    const second = store.recordPoll(
      REPO,
      [observed('ws/repo#1', [{ id: 10 }, { id: 11, authorUuid: '{alice}' }])],
      NOW,
    );
    expect(second.newComments).toEqual([{ prKey: 'ws/repo#1', commentId: 11 }]);
    expect(store.isCommentUnread('ws/repo#1', 11)).toBe(true);
    const third = store.recordPoll(
      REPO,
      [observed('ws/repo#1', [{ id: 10 }, { id: 11, authorUuid: '{alice}' }])],
      NOW,
    );
    expect(third.newComments).toEqual([]);
  });

  it('never marks the signed-in user’s own comments as new', () => {
    store.recordPoll(REPO, [observed('ws/repo#1')], NOW);
    const activity = store.recordPoll(
      REPO,
      [observed('ws/repo#1', [{ id: 5, authorUuid: ME.uuid }])],
      NOW,
    );
    expect(activity.newComments).toEqual([]);
    expect(store.unreadTotal()).toBe(0);
  });

  it('recognises own comments and the same account despite uuid brace/case differences', () => {
    store.recordPoll(REPO, [observed('ws/repo#1')], NOW);
    const activity = store.recordPoll(
      REPO,
      [observed('ws/repo#1', [{ id: 5, authorUuid: ME.uuid.slice(1, -1).toUpperCase() }])],
      NOW,
    );
    expect(activity.newComments).toEqual([]);
    store.setIdentity({ ...ME, uuid: ME.uuid.toUpperCase() });
    expect(store.getPr('ws/repo#1')).toBeDefined(); // same account: state kept
  });

  it('flags a PR first seen after baselining as new but baselines its existing comments', () => {
    store.recordPoll(REPO, [], NOW);
    const activity = store.recordPoll(REPO, [observed('ws/repo#2', [{ id: 1 }, { id: 2 }])], NOW);
    expect(activity.newPrs).toEqual(['ws/repo#2']);
    expect(activity.newComments).toEqual([]);
    expect(store.isPrUnread('ws/repo#2')).toBe(true);
    expect(store.unreadTotal()).toBe(1);
  });

  it('baselines each repository separately', () => {
    store.recordPoll('ws/a', [observed('ws/a#1')], NOW);
    const activity = store.recordPoll('ws/b', [observed('ws/b#1')], NOW);
    expect(activity.newPrs).toEqual([]);
  });

  it('keeps old comment ids when comments were not refetched', () => {
    store.recordPoll(REPO, [observed('ws/repo#1', [{ id: 1 }])], NOW);
    store.recordPoll(REPO, [{ key: 'ws/repo#1', updatedOn: 't2', commentCount: 1 }], NOW);
    expect(store.getPr('ws/repo#1')?.comments).toHaveProperty('1');
    expect(store.getPr('ws/repo#1')?.updatedOn).toBe('t2');
  });
});

describe('read marking and counts', () => {
  beforeEach(() => {
    store.recordPoll(REPO, [], NOW);
    store.recordPoll(REPO, [observed('ws/repo#1')], NOW);
    store.recordPoll(
      REPO,
      [
        observed('ws/repo#1', [
          { id: 1, authorUuid: '{a}' },
          { id: 2, authorUuid: '{a}' },
        ]),
      ],
      NOW,
    );
  });

  it('counts unread PRs plus unread comments', () => {
    expect(store.unreadTotal()).toBe(3);
    expect(store.unreadTotal(['ws/repo#1'])).toBe(3);
    expect(store.unreadTotal(['ws/repo#99'])).toBe(0);
  });

  it('marks individual comments, PRs and everything read', () => {
    store.markCommentsRead('ws/repo#1', [1]);
    expect(store.unreadTotal()).toBe(2);
    store.markPrRead('ws/repo#1');
    expect(store.unreadTotal()).toBe(1);
    store.markAllRead();
    expect(store.unreadTotal()).toBe(0);
  });
});

describe('persistence', () => {
  it('survives a restart without re-announcing anything', async () => {
    store.recordPoll(REPO, [observed('ws/repo#1', [{ id: 1 }])], NOW);
    store.recordPoll(REPO, [observed('ws/repo#1', [{ id: 1 }, { id: 2, authorUuid: '{a}' }])], NOW);
    store.markCommentsRead('ws/repo#1', [2]);
    await store.flush();

    const restarted = new StateStore(memento, testLogger);
    expect(restarted.identity).toEqual(ME);
    expect(restarted.isCommentUnread('ws/repo#1', 2)).toBe(false);
    const activity = restarted.recordPoll(
      REPO,
      [observed('ws/repo#1', [{ id: 1 }, { id: 2, authorUuid: '{a}' }])],
      NOW,
    );
    expect(activity).toEqual({ newPrs: [], newComments: [] });
  });

  it('resets corrupt or unknown-version state instead of crashing', () => {
    for (const garbage of ['nonsense', { version: 99, repos: {}, prs: {} }, { version: 1 }]) {
      const broken = new FakeMemento();
      broken.data.set(STATE_KEY, garbage);
      const fresh = new StateStore(broken, testLogger);
      expect(fresh.unreadTotal()).toBe(0);
      expect(fresh.isBaselined(REPO)).toBe(false);
    }
  });

  it('does not write when nothing changed', async () => {
    await store.flush();
    memento.data.clear();
    await store.flush();
    expect(memento.data.size).toBe(0);
  });

  it('clears state when a different account signs in, keeps it for the same account', () => {
    store.recordPoll(REPO, [observed('ws/repo#1')], NOW);
    store.setIdentity({ ...ME });
    expect(store.getPr('ws/repo#1')).toBeDefined();
    store.setIdentity({ uuid: '{other}', displayName: 'Other' });
    expect(store.getPr('ws/repo#1')).toBeUndefined();
    expect(store.isBaselined(REPO)).toBe(false);
  });
});

describe('StateStore.recordPoll with several scopes', () => {
  it('baselines a workspace scope independently of repository scopes', () => {
    store.recordPoll(REPO, [observed('ws/repo#1')], NOW);
    const activity = store.recordPoll(
      [REPO, 'workspace:other'],
      [
        { ...observed('ws/repo#2'), scopes: [REPO] },
        { ...observed('o/lib#1', [{ id: 5 }]), scopes: ['workspace:other'] },
      ],
      NOW,
    );
    expect(activity.newPrs).toEqual(['ws/repo#2']); // o/lib#1 is baselined silently
    expect(store.isPrUnread('o/lib#1')).toBe(false);
    expect(store.isBaselined('workspace:other')).toBe(true);
  });

  it('treats a PR as new when any scope that listed it was already baselined', () => {
    store.recordPoll(REPO, [], NOW);
    const activity = store.recordPoll(
      [REPO, 'workspace:ws'],
      [{ ...observed('ws/repo#1'), scopes: [REPO, 'workspace:ws'] }],
      NOW,
    );
    expect(activity.newPrs).toEqual(['ws/repo#1']);
  });

  it('does not baseline scopes that were not visited (failed source)', () => {
    store.recordPoll([REPO], [], NOW);
    expect(store.isBaselined('workspace:down')).toBe(false);
  });
});

describe('pruning', () => {
  it('drops PRs not seen for more than 14 days', () => {
    store.recordPoll(REPO, [observed('ws/repo#1'), observed('ws/repo#2')], NOW);
    const later = new Date(NOW.getTime() + 15 * 24 * 3600 * 1000);
    store.recordPoll(REPO, [observed('ws/repo#2')], later);
    expect(store.getPr('ws/repo#1')).toBeUndefined();
    expect(store.getPr('ws/repo#2')).toBeDefined();
  });

  it('keeps the total comment count under the cap by dropping the oldest PRs', () => {
    const many = (n: number) => Array.from({ length: n }, (_, i) => ({ id: i + 1 }));
    store.recordPoll(REPO, [observed('ws/repo#1', many(3000))], new Date(NOW.getTime() - 1000));
    store.recordPoll(REPO, [observed('ws/repo#2', many(3000))], NOW);
    expect(store.getPr('ws/repo#1')).toBeUndefined();
    expect(store.getPr('ws/repo#2')).toBeDefined();
  });
});

describe('StateStore merge-ready marks', () => {
  it('remembers a mark per tracked PR across a restart, and ignores unknown PRs', async () => {
    store.recordPoll(REPO, [observed('ws/repo#1')], NOW);
    expect(store.getMergeReadyMark('ws/repo#1')).toBeUndefined();
    store.setMergeReadyMark('ws/repo#1', ['a', 'b']);
    store.setMergeReadyMark('ws/repo#9', ['x']); // never observed
    await store.flush();
    const reloaded = new StateStore(memento, testLogger);
    expect(reloaded.getMergeReadyMark('ws/repo#1')).toEqual(['a', 'b']);
    expect(reloaded.getMergeReadyMark('ws/repo#9')).toBeUndefined();
    reloaded.setMergeReadyMark('ws/repo#1', []);
    expect(reloaded.getMergeReadyMark('ws/repo#1')).toEqual([]);
    reloaded.setMergeReadyMark('ws/repo#1', undefined);
    expect(reloaded.getMergeReadyMark('ws/repo#1')).toBeUndefined();
  });

  it('does not rewrite the state when a mark is unchanged', async () => {
    store.recordPoll(REPO, [observed('ws/repo#1')], NOW);
    await store.flush();
    store.setMergeReadyMark('ws/repo#1', ['a']);
    await store.flush();
    const writes = memento.data.get(STATE_KEY);
    store.setMergeReadyMark('ws/repo#1', ['a']);
    await store.flush();
    expect(memento.data.get(STATE_KEY)).toBe(writes);
  });

  it('forgets marks with the PR when it is pruned', () => {
    store.recordPoll(REPO, [observed('ws/repo#1')], NOW);
    store.setMergeReadyMark('ws/repo#1', ['a']);
    store.recordPoll(REPO, [observed('ws/repo#2')], new Date(NOW.getTime() + 15 * 24 * 3600_000));
    expect(store.getMergeReadyMark('ws/repo#1')).toBeUndefined();
  });
});

describe('StateStore with state written by a build that stored approvedObservedAt', () => {
  it('loads it, keeps read flags and ignores the leftover field', async () => {
    store.recordPoll(REPO, [observed('ws/repo#1', [{ id: 10 }])], NOW);
    await store.flush();
    const stored = memento.data.get(STATE_KEY) as {
      prs: Record<string, Record<string, unknown>>;
    };
    stored.prs['ws/repo#1']!.approvedObservedAt = NOW.toISOString();
    const reloaded = new StateStore(memento, testLogger);
    expect(reloaded.isCommentUnread('ws/repo#1', 10)).toBe(false);
    expect(reloaded.getPr('ws/repo#1')?.commentCount).toBe(1);
    reloaded.recordPoll(REPO, [observed('ws/repo#1', [{ id: 10 }, { id: 11 }])], NOW);
    expect(reloaded.isCommentUnread('ws/repo#1', 11)).toBe(true);
  });
});
