import { describe, expect, it } from 'vitest';
import type { RepoSnapshot } from '../../../src/poll/pollEngine';
import { buildThreads } from '../../../src/poll/threads';
import {
  ATTACHMENTS_KEY,
  AttachmentStore,
  attachedThreads,
  liveViewOf,
  unresolvedThreads,
} from '../../../src/session/attachments';
import { FakeMemento, makeComment, makePr } from '../helpers';

const PR = 'ws/repo#7';
const OTHER = 'ws/repo#8';

function store(): { store: AttachmentStore; memento: FakeMemento } {
  const memento = new FakeMemento();
  return { store: new AttachmentStore(memento), memento };
}

describe('AttachmentStore', () => {
  it('attaches many comments to one PR, sorted and without duplicates', async () => {
    const { store: s } = store();
    expect(await s.attach(PR, [30, 10, 20])).toBe(3);
    expect(await s.attach(PR, [20, 40])).toBe(1);
    expect(s.ids(PR)).toEqual([10, 20, 30, 40]);
    expect(s.count(PR)).toBe(4);
    expect(s.has(PR, 30)).toBe(true);
    expect(s.has(PR, 31)).toBe(false);
    expect(s.ids(OTHER)).toEqual([]);
  });

  it('keeps each PR separate', async () => {
    const { store: s } = store();
    await s.attach(PR, [1]);
    await s.attach(OTHER, [1, 2]);
    await s.detach(PR, [1]);
    expect(s.ids(PR)).toEqual([]);
    expect(s.ids(OTHER)).toEqual([1, 2]);
  });

  it('toggles between attached and detached', async () => {
    const { store: s } = store();
    expect(await s.toggle(PR, 5)).toBe(true);
    expect(s.has(PR, 5)).toBe(true);
    expect(await s.toggle(PR, 5)).toBe(false);
    expect(s.has(PR, 5)).toBe(false);
  });

  it('detaches and clears, removing empty PR entries from storage', async () => {
    const { store: s, memento } = store();
    await s.attach(PR, [1, 2, 3]);
    expect(await s.detach(PR, [2, 99])).toBe(1);
    expect(s.ids(PR)).toEqual([1, 3]);
    await s.clear(PR);
    expect(s.ids(PR)).toEqual([]);
    expect(memento.data.get(ATTACHMENTS_KEY)).toEqual({});
  });

  it('survives a restart: a new store over the same storage sees the ids, and only ids are stored', async () => {
    const { store: s, memento } = store();
    await s.attach(PR, [4, 2]);
    expect(new AttachmentStore(memento).ids(PR)).toEqual([2, 4]);
    expect(JSON.stringify([...memento.data])).not.toMatch(/comment \d/);
    expect(memento.data.get(ATTACHMENTS_KEY)).toEqual({ [PR]: [2, 4] });
  });

  it('ignores damaged stored values instead of throwing', () => {
    const memento = new FakeMemento();
    memento.data.set(ATTACHMENTS_KEY, { [PR]: [3, 'x', -1, 1.5, null, 3], [OTHER]: 'nope' });
    expect(new AttachmentStore(memento).ids(PR)).toEqual([3]);
    expect(new AttachmentStore(memento).ids(OTHER)).toEqual([]);
    memento.data.set(ATTACHMENTS_KEY, ['not', 'an', 'object']);
    expect(new AttachmentStore(memento).ids(PR)).toEqual([]);
  });

  it('caps the attachments of one PR', async () => {
    const { store: s } = store();
    await s.attach(
      PR,
      Array.from({ length: 800 }, (_, i) => i),
    );
    expect(s.count(PR)).toBe(500);
  });
});

function snapshot(
  prs: { id: number; comments: number[]; truncated?: boolean }[],
  extra: Partial<RepoSnapshot> = {},
): RepoSnapshot {
  const repo = { workspace: 'ws', slug: 'repo' };
  return {
    repo,
    prs: prs.map((p) => ({
      key: `ws/repo#${p.id}`,
      repo,
      role: 'author' as const,
      pr: makePr(p.id),
      comments: p.comments.map((id) => makeComment(id)),
      commentsTruncated: p.truncated ?? false,
    })),
    ...extra,
  };
}

describe('AttachmentStore.prune', () => {
  it('drops comments that disappeared and PRs that are gone', async () => {
    const { store: s } = store();
    await s.attach(PR, [1, 2, 3]);
    await s.attach(OTHER, [9]);
    const changed = await s.prune(liveViewOf([snapshot([{ id: 7, comments: [1, 3] }])]));
    expect(changed).toBe(true);
    expect(s.ids(PR)).toEqual([1, 3]);
    expect(s.ids(OTHER)).toEqual([]);
  });

  it('removes a PR entry once its last comment is gone', async () => {
    const { store: s, memento } = store();
    await s.attach(PR, [1]);
    await s.prune(liveViewOf([snapshot([{ id: 7, comments: [] }])]));
    expect(memento.data.get(ATTACHMENTS_KEY)).toEqual({});
  });

  it('does not write when nothing changes', async () => {
    const { store: s, memento } = store();
    await s.attach(PR, [1]);
    let writes = 0;
    const original = memento.update.bind(memento);
    memento.update = async (key, value) => {
      writes += 1;
      return original(key, value);
    };
    expect(await s.prune(liveViewOf([snapshot([{ id: 7, comments: [1] }])]))).toBe(false);
    expect(writes).toBe(0);
  });

  it('keeps everything from a repository whose poll failed (stale data) or that was not polled', async () => {
    const { store: s } = store();
    await s.attach(PR, [1]);
    await s.attach('other/repo#1', [5]);
    const failed = snapshot([], { error: { kind: 'unexpected', message: 'boom' } });
    await s.prune(liveViewOf([failed]));
    expect(s.ids(PR)).toEqual([1]);
    expect(s.ids('other/repo#1')).toEqual([5]);
  });

  it('does not treat a missing comment as gone when the comment list was truncated', async () => {
    const { store: s } = store();
    await s.attach(PR, [1, 50]);
    await s.prune(liveViewOf([snapshot([{ id: 7, comments: [1], truncated: true }])]));
    expect(s.ids(PR)).toEqual([1, 50]);
  });

  it('matches attachments to thread roots, not to replies', async () => {
    const { store: s } = store();
    await s.attach(PR, [1, 2]);
    const repo = { workspace: 'ws', slug: 'repo' };
    const snap: RepoSnapshot = {
      repo,
      prs: [
        {
          key: PR,
          repo,
          role: 'author',
          pr: makePr(7),
          comments: [makeComment(1), makeComment(2, { parentId: 1 })],
          commentsTruncated: false,
        },
      ],
    };
    await s.prune(liveViewOf([snap]));
    expect(s.ids(PR)).toEqual([1]);
  });
});

describe('thread selection helpers', () => {
  const threads = buildThreads([
    makeComment(1),
    makeComment(2, { resolved: true }),
    makeComment(3),
    makeComment(4, { parentId: 3 }),
  ]);

  it('selects attached threads by root id, resolved ones included', () => {
    expect(attachedThreads(threads, [2, 3]).map((t) => t.root.id)).toEqual([2, 3]);
    expect(attachedThreads(threads, [4, 99])).toEqual([]);
    expect(attachedThreads(threads, [])).toEqual([]);
  });

  it('lists unresolved threads for the fallback', () => {
    expect(unresolvedThreads(threads).map((t) => t.root.id)).toEqual([1, 3]);
  });
});
