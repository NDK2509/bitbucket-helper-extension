import { describe, expect, it } from 'vitest';
import { buildThreads } from '../../../src/poll/threads';
import { makeComment } from '../helpers';

describe('buildThreads', () => {
  it('groups replies under their root, oldest first', () => {
    const threads = buildThreads([
      makeComment(3, { parentId: 1, createdOn: '2026-11-02T00:00:03Z' }),
      makeComment(1, { createdOn: '2026-11-02T00:00:01Z' }),
      makeComment(2, { parentId: 1, createdOn: '2026-11-02T00:00:02Z' }),
      makeComment(4, { createdOn: '2026-11-02T00:00:04Z' }),
    ]);
    expect(threads.map((t) => [t.root.id, t.replies.map((r) => r.id)])).toEqual([
      [1, [2, 3]],
      [4, []],
    ]);
  });

  it('attaches nested replies to the root of the chain', () => {
    const threads = buildThreads([
      makeComment(1, { createdOn: '2026-11-02T00:00:01Z' }),
      makeComment(2, { parentId: 1, createdOn: '2026-11-02T00:00:02Z' }),
      makeComment(3, { parentId: 2, createdOn: '2026-11-02T00:00:03Z' }),
    ]);
    expect(threads).toHaveLength(1);
    expect(threads[0]?.replies.map((r) => r.id)).toEqual([2, 3]);
  });

  it('keeps replies whose parent is missing (deleted) as their own threads', () => {
    const threads = buildThreads([makeComment(5, { parentId: 99 })]);
    expect(threads).toHaveLength(1);
    expect(threads[0]?.root.id).toBe(5);
  });

  it('survives parent cycles', () => {
    const threads = buildThreads([
      makeComment(1, { parentId: 2 }),
      makeComment(2, { parentId: 1 }),
    ]);
    expect(threads.length).toBeGreaterThan(0);
  });

  it('takes resolution from the root comment', () => {
    const [thread] = buildThreads([
      makeComment(1, { resolved: true }),
      makeComment(2, { parentId: 1, createdOn: '2026-11-02T00:00:09Z' }),
    ]);
    expect(thread?.resolved).toBe(true);
  });
});
