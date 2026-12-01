import { describe, expect, it } from 'vitest';
import type { MergeReadiness } from '../../../src/api/review';
import { mergeVerdict, nextMergeReadyMark } from '../../../src/poll/mergeReadyAlerts';
import type { MergeVerdict } from '../../../src/poll/mergeReadyAlerts';

const readiness = (over: Partial<MergeReadiness> = {}): MergeReadiness => ({
  ready: true,
  missingRequired: [],
  requiredApproved: ['Rikai.Thoan'],
  anyOfApproved: [],
  missingAnyOf: [],
  approvals: 2,
  approvalsNeeded: 2,
  moreApprovalsNeeded: 0,
  approverIds: ['bob', 'rikai'],
  changesRequestedBy: [],
  unmatched: [],
  ...over,
});
const author = { role: 'author' as const, pr: { draft: false } };

describe('mergeVerdict', () => {
  it('is ready only with a satisfied rule, a known clean conflict state and no draft', () => {
    expect(mergeVerdict({ ...author, mergeReadiness: readiness(), conflict: 'clean' })).toEqual({
      state: 'ready',
      approvers: ['bob', 'rikai'],
    });
    expect(mergeVerdict({ ...author, mergeReadiness: readiness(), conflict: 'conflicts' })).toEqual(
      { state: 'notReady' },
    );
    expect(
      mergeVerdict({
        role: 'author',
        pr: { draft: true },
        mergeReadiness: readiness(),
        conflict: 'clean',
      }),
    ).toEqual({ state: 'notReady' });
    expect(
      mergeVerdict({
        ...author,
        mergeReadiness: readiness({ ready: false, changesRequestedBy: ['Carol'] }),
        conflict: 'clean',
      }),
    ).toEqual({ state: 'notReady' });
  });

  it('is unknown, never "not ready", when approvals or the conflict state are missing', () => {
    expect(mergeVerdict({ ...author, conflict: 'clean' })).toEqual({ state: 'unknown' });
    expect(mergeVerdict({ ...author, mergeReadiness: readiness() })).toEqual({ state: 'unknown' });
  });

  it('does not apply to PRs I review', () => {
    expect(
      mergeVerdict({
        role: 'reviewer',
        pr: { draft: false },
        mergeReadiness: readiness(),
        conflict: 'clean',
      }),
    ).toBeUndefined();
  });
});

describe('nextMergeReadyMark', () => {
  const ready = (...approvers: string[]): MergeVerdict => ({ state: 'ready', approvers });
  const notReady: MergeVerdict = { state: 'notReady' };
  const unknown: MergeVerdict = { state: 'unknown' };

  it('does not announce a PR that is already ready the first time it is judged', () => {
    expect(nextMergeReadyMark(undefined, ready('a', 'b'))).toEqual({
      alert: false,
      mark: ['a', 'b'],
    });
  });

  it('announces the transition from not ready to ready, once', () => {
    const armed = nextMergeReadyMark(undefined, notReady);
    expect(armed).toEqual({ alert: false, mark: [] });
    const fired = nextMergeReadyMark(armed.mark, ready('a', 'b'));
    expect(fired).toEqual({ alert: true, mark: ['a', 'b'] });
    expect(nextMergeReadyMark(fired.mark, ready('a', 'b'))).toEqual({
      alert: false,
      mark: ['a', 'b'],
    });
  });

  it('does not repeat for the same approvals after a restart (the mark is persisted)', () => {
    // After a restart the previous mark comes from storage, not from memory.
    expect(nextMergeReadyMark(['a', 'b'], ready('a', 'b')).alert).toBe(false);
  });

  it('does not announce again when more people approve while it stays ready', () => {
    expect(nextMergeReadyMark(['a', 'b'], ready('a', 'b', 'c'))).toEqual({
      alert: false,
      mark: ['a', 'b', 'c'],
    });
  });

  it('re-arms when it stops being ready, so the same approvers announce again later', () => {
    const rearmed = nextMergeReadyMark(['a', 'b'], notReady); // changes requested, reset, conflict
    expect(rearmed.mark).toEqual([]);
    expect(nextMergeReadyMark(rearmed.mark, ready('a', 'b')).alert).toBe(true);
  });

  it('keeps everything as it was when the data is unknown (a failed refresh neither alerts nor re-arms)', () => {
    expect(nextMergeReadyMark(['a'], unknown)).toEqual({ alert: false, mark: ['a'] });
    expect(nextMergeReadyMark([], unknown)).toEqual({ alert: false, mark: [] });
    expect(nextMergeReadyMark(undefined, unknown)).toEqual({ alert: false, mark: undefined });
    // ready -> unknown -> ready must not alert
    const afterGap = nextMergeReadyMark(nextMergeReadyMark(['a'], unknown).mark, ready('a'));
    expect(afterGap.alert).toBe(false);
  });
});
