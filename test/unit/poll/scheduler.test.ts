import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PollScheduler } from '../../../src/poll/scheduler';
import type { PollOutcome } from '../../../src/poll/scheduler';
import { testLogger } from '../helpers';

const INTERVAL = 120_000;
let outcomes: PollOutcome[];
let runs: number;
let clock: number;

function scheduler(extra: Partial<ConstructorParameters<typeof PollScheduler>[0]> = {}) {
  return new PollScheduler({
    runPoll: async () => {
      runs += 1;
      return outcomes.shift() ?? { ok: true, nearLimit: false };
    },
    getIntervalMs: () => INTERVAL,
    log: testLogger,
    now: () => clock,
    ...extra,
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  outcomes = [];
  runs = 0;
  clock = 1_000_000;
});
afterEach(() => {
  vi.useRealTimers();
});

describe('PollScheduler', () => {
  it('polls after the initial delay and then every interval', async () => {
    const s = scheduler();
    s.start(1000);
    await vi.advanceTimersByTimeAsync(999);
    expect(runs).toBe(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(runs).toBe(1);
    await vi.advanceTimersByTimeAsync(INTERVAL);
    expect(runs).toBe(2);
    s.dispose();
  });

  it('never overlaps polls', async () => {
    let release: () => void = () => undefined;
    let concurrent = 0;
    let maxConcurrent = 0;
    const s = scheduler({
      runPoll: async () => {
        concurrent += 1;
        maxConcurrent = Math.max(maxConcurrent, concurrent);
        await new Promise<void>((resolve) => (release = resolve));
        concurrent -= 1;
        return { ok: true, nearLimit: false };
      },
    });
    s.start(0);
    await vi.advanceTimersByTimeAsync(0);
    clock += 10_000;
    const manual = s.refresh(); // joins the in-flight poll
    release();
    await manual;
    expect(maxConcurrent).toBe(1);
    s.dispose();
  });

  it('backs off exponentially on failure and resets after success', async () => {
    outcomes = [
      { ok: false, reason: 'transient' },
      { ok: false, reason: 'transient' },
    ];
    const s = scheduler();
    s.start(0);
    await vi.advanceTimersByTimeAsync(0);
    expect(runs).toBe(1);
    await vi.advanceTimersByTimeAsync(INTERVAL * 2 - 1);
    expect(runs).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(runs).toBe(2);
    await vi.advanceTimersByTimeAsync(INTERVAL * 4);
    expect(runs).toBe(3); // third run succeeds
    expect(s.nextDelayMs).toBe(INTERVAL);
    s.dispose();
  });

  it('caps backoff at 15 minutes', async () => {
    outcomes = Array.from({ length: 6 }, () => ({
      ok: false as const,
      reason: 'transient' as const,
    }));
    const s = scheduler();
    s.start(0);
    for (let i = 0; i < 6; i += 1) {
      await vi.advanceTimersByTimeAsync(15 * 60_000);
    }
    expect(s.nextDelayMs).toBeLessThanOrEqual(15 * 60_000);
    s.dispose();
  });

  it('honours Retry-After when larger than the backoff', async () => {
    outcomes = [{ ok: false, reason: 'rateLimited', retryAfterMs: 10 * 60_000 }];
    const s = scheduler();
    s.start(0);
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(10 * 60_000 - 1);
    expect(runs).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(runs).toBe(2);
    s.dispose();
  });

  it('doubles the interval while near the rate limit', async () => {
    outcomes = [{ ok: true, nearLimit: true }];
    const s = scheduler();
    s.start(0);
    await vi.advanceTimersByTimeAsync(0);
    expect(s.nextDelayMs).toBe(INTERVAL * 2);
    await vi.advanceTimersByTimeAsync(INTERVAL * 2);
    expect(runs).toBe(2);
    expect(s.nextDelayMs).toBe(INTERVAL); // second run reported no near-limit
    s.dispose();
  });

  it('stops automatic polling after an auth failure until restarted', async () => {
    outcomes = [{ ok: false, reason: 'auth' }];
    const s = scheduler();
    s.start(0);
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(INTERVAL * 10);
    expect(runs).toBe(1);
    s.start(0);
    await vi.advanceTimersByTimeAsync(0);
    expect(runs).toBe(2);
    s.dispose();
  });

  it('debounces manual refresh to one per 5 seconds and resets the timer', async () => {
    const s = scheduler();
    s.start(60_000);
    clock += 10_000;
    await s.refresh();
    expect(runs).toBe(1);
    clock += 1000;
    expect(await s.refresh()).toBeUndefined();
    expect(runs).toBe(1);
    clock += 5000;
    await s.refresh();
    expect(runs).toBe(2);
    await vi.advanceTimersByTimeAsync(INTERVAL - 1);
    expect(runs).toBe(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(runs).toBe(3);
    s.dispose();
  });

  it('clears its timer on dispose and aborts the shared signal', async () => {
    let signal: AbortSignal | undefined;
    const s = scheduler({
      runPoll: async (sig) => {
        signal = sig;
        runs += 1;
        return { ok: true, nearLimit: false };
      },
    });
    s.start(0);
    await vi.advanceTimersByTimeAsync(0);
    s.dispose();
    expect(vi.getTimerCount()).toBe(0);
    expect(signal?.aborted).toBe(true);
    await vi.advanceTimersByTimeAsync(INTERVAL * 3);
    expect(runs).toBe(1);
  });

  it('survives a runPoll that throws', async () => {
    const s = scheduler({
      runPoll: async () => {
        runs += 1;
        throw new Error('boom');
      },
    });
    s.start(0);
    await vi.advanceTimersByTimeAsync(0);
    expect(runs).toBe(1);
    await vi.advanceTimersByTimeAsync(INTERVAL * 2);
    expect(runs).toBe(2);
    s.dispose();
  });
});
