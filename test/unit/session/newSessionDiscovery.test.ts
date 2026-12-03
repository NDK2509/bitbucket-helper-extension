import { describe, expect, it } from 'vitest';
import {
  cwdMatches,
  judgeCandidates,
  watchForNewSessions,
} from '../../../src/session/newSessionDiscovery';
import type { DiscoveryExpectation } from '../../../src/session/newSessionDiscovery';
import type { SessionSummary } from '../../../src/session/sessionIndex';

const expectation: DiscoveryExpectation = {
  cwds: ['/work/app', '/real/work/app'],
  sourceBranch: 'feature/x',
};

const session = (id: string, over: Partial<SessionSummary> = {}): SessionSummary => ({
  id,
  title: `Session ${id}`,
  modifiedAt: 1000,
  cwd: '/work/app',
  gitBranch: 'feature/x',
  ...over,
});

describe('cwdMatches', () => {
  it('matches the chosen folder or its real path, with trailing slashes ignored', () => {
    expect(cwdMatches(session('a'), expectation)).toBe(true);
    expect(cwdMatches(session('a', { cwd: '/real/work/app/' }), expectation)).toBe(true);
  });

  it('rejects other folders, sub folders and sessions with no recorded folder', () => {
    expect(cwdMatches(session('a', { cwd: '/work/app/sub' }), expectation)).toBe(false);
    expect(cwdMatches(session('a', { cwd: '/work/other' }), expectation)).toBe(false);
    const noCwd = session('a');
    delete noCwd.cwd;
    expect(cwdMatches(noCwd, expectation)).toBe(false);
  });
});

describe('judgeCandidates', () => {
  it('links automatically only for exactly one candidate in the folder on the PR branch', () => {
    const only = session('a');
    expect(judgeCandidates([only], expectation, true)).toEqual({ kind: 'auto', session: only });
  });

  it('asks instead when auto-link is off', () => {
    const only = session('a');
    expect(judgeCandidates([only], expectation, false)).toEqual({ kind: 'ask', sessions: [only] });
  });

  it('asks when the branch differs, was different at the start, or is unknown', () => {
    for (const over of [{ gitBranch: 'main' }, { startBranch: 'main' }, { gitBranch: undefined }]) {
      const s = session('a', over);
      expect(judgeCandidates([s], expectation, true)).toEqual({ kind: 'ask', sessions: [s] });
    }
  });

  it('asks, newest first, when several candidates match, ignoring those in other folders', () => {
    const older = session('a', { modifiedAt: 1000 });
    const newer = session('b', { modifiedAt: 2000 });
    const elsewhere = session('c', { cwd: '/work/other', modifiedAt: 3000 });
    expect(judgeCandidates([older, elsewhere, newer], expectation, true)).toEqual({
      kind: 'ask',
      sessions: [newer, older],
    });
  });

  it('finds nothing when no candidate is in the folder', () => {
    expect(judgeCandidates([], expectation, true)).toEqual({ kind: 'none' });
    expect(judgeCandidates([session('c', { cwd: '/x' })], expectation, true)).toEqual({
      kind: 'none',
    });
  });
});

describe('watchForNewSessions', () => {
  function clock() {
    let now = 0;
    const sleeps: number[] = [];
    return {
      sleeps,
      now: () => now,
      sleep: (ms: number) => {
        sleeps.push(ms);
        now += ms;
        return Promise.resolve();
      },
    };
  }
  const base = { expectation, intervalMs: 1000, windowMs: 5000, settleMs: 500 };

  it('polls until a matching session appears, then settles and rescans once', async () => {
    const t = clock();
    const scans = [[], [], [session('a')], [session('a'), session('b')]];
    let call = 0;
    const found = await watchForNewSessions({
      ...base,
      ...t,
      scan: () => Promise.resolve(scans[Math.min(call++, scans.length - 1)] ?? []),
    });
    expect(found.map((s) => s.id)).toEqual(['a', 'b']);
    expect(t.sleeps).toEqual([1000, 1000, 500]);
  });

  it('ignores sessions in other folders and gives up when the window ends', async () => {
    const t = clock();
    const found = await watchForNewSessions({
      ...base,
      ...t,
      scan: () => Promise.resolve([session('x', { cwd: '/elsewhere' })]),
    });
    expect(found).toEqual([]);
    expect(t.sleeps.reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(5000);
  });

  it('treats a failing scan as "nothing yet"', async () => {
    const t = clock();
    let call = 0;
    const found = await watchForNewSessions({
      ...base,
      ...t,
      scan: () =>
        call++ === 0 ? Promise.reject(new Error('EIO')) : Promise.resolve([session('a')]),
    });
    expect(found.map((s) => s.id)).toEqual(['a']);
  });

  it('stops at once when aborted', async () => {
    const t = clock();
    const abort = new AbortController();
    abort.abort();
    let scanned = 0;
    const found = await watchForNewSessions({
      ...base,
      ...t,
      signal: abort.signal,
      scan: () => {
        scanned += 1;
        return Promise.resolve([session('a')]);
      },
    });
    expect(found).toEqual([]);
    expect(scanned).toBe(0);
  });

  it('drops the result when aborted during the settle wait', async () => {
    const t = clock();
    const abort = new AbortController();
    const found = await watchForNewSessions({
      ...base,
      now: t.now,
      sleep: (ms) => {
        abort.abort();
        return t.sleep(ms);
      },
      signal: abort.signal,
      scan: () => Promise.resolve([session('a')]),
    });
    expect(found).toEqual([]);
  });
});
