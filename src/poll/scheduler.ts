import type { Logger } from '../util/logger';

export type PollOutcome =
  | { ok: true; nearLimit: boolean }
  | {
      ok: false;
      reason: 'auth' | 'rateLimited' | 'transient' | 'other';
      retryAfterMs?: number;
    };

export interface SchedulerOptions {
  runPoll: (signal: AbortSignal) => Promise<PollOutcome>;
  /** Normal interval in ms (already clamped). Read on every reschedule. */
  getIntervalMs: () => number;
  log: Logger;
  /** Minimum gap between manual refreshes. */
  minRefreshGapMs?: number;
  maxBackoffMs?: number;
  now?: () => number;
}

/**
 * Timer-driven poller: never overlaps polls, backs off exponentially on failure
 * (honouring Retry-After), doubles the interval while Bitbucket reports it is near its
 * rate limit, stops on auth failure until `resume()`, and clears its timer on `dispose()`.
 */
export class PollScheduler {
  private timer: ReturnType<typeof setTimeout> | undefined;
  private inFlight: Promise<PollOutcome> | undefined;
  private lastStartedAt = Number.NEGATIVE_INFINITY;
  private consecutiveFailures = 0;
  private nearLimit = false;
  private running = false;
  private readonly abort = new AbortController();
  private readonly now: () => number;
  private readonly minRefreshGapMs: number;
  private readonly maxBackoffMs: number;

  constructor(private readonly options: SchedulerOptions) {
    this.now = options.now ?? Date.now;
    this.minRefreshGapMs = options.minRefreshGapMs ?? 5_000;
    this.maxBackoffMs = options.maxBackoffMs ?? 15 * 60_000;
  }

  /** Begin automatic polling; the first poll runs after `initialDelayMs`. */
  start(initialDelayMs = 0): void {
    this.running = true;
    this.consecutiveFailures = 0;
    this.schedule(initialDelayMs);
  }

  /** Stop automatic polling (sign-out). A poll already in flight finishes but is not rescheduled. */
  stop(): void {
    this.running = false;
    this.clearTimer();
  }

  /** Manual refresh: runs now, resets the timer, debounced to one per `minRefreshGapMs`. */
  refresh(): Promise<PollOutcome | undefined> {
    if (this.inFlight) {
      return this.inFlight;
    }
    if (this.now() - this.lastStartedAt < this.minRefreshGapMs) {
      return Promise.resolve(undefined);
    }
    this.clearTimer();
    this.running = true;
    return this.tick();
  }

  dispose(): void {
    this.running = false;
    this.clearTimer();
    this.abort.abort();
  }

  /** Current delay that would be used after a success (for tests/diagnostics). */
  get nextDelayMs(): number {
    return this.computeDelay();
  }

  private schedule(delayMs: number): void {
    this.clearTimer();
    if (!this.running || this.abort.signal.aborted) {
      return;
    }
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.tick();
    }, delayMs);
  }

  private clearTimer(): void {
    if (this.timer !== undefined) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
  }

  private async tick(): Promise<PollOutcome> {
    if (this.inFlight) {
      return this.inFlight; // never overlap
    }
    this.lastStartedAt = this.now();
    this.inFlight = this.runGuarded();
    try {
      return await this.inFlight;
    } finally {
      this.inFlight = undefined;
    }
  }

  private async runGuarded(): Promise<PollOutcome> {
    let outcome: PollOutcome;
    try {
      outcome = await this.options.runPoll(this.abort.signal);
    } catch (error) {
      this.options.log.error(
        `Poll threw unexpectedly: ${error instanceof Error ? error.name : 'error'}`,
      );
      outcome = { ok: false, reason: 'other' };
    }
    if (this.abort.signal.aborted) {
      return outcome;
    }

    if (outcome.ok) {
      this.consecutiveFailures = 0;
      this.nearLimit = outcome.nearLimit;
      this.schedule(this.computeDelay());
    } else if (outcome.reason === 'auth') {
      this.running = false; // wait for resume() after the user signs in again
      this.clearTimer();
    } else {
      this.consecutiveFailures += 1;
      const delay = Math.max(this.computeDelay(), outcome.retryAfterMs ?? 0);
      this.options.log.warn(
        `Poll failed (${outcome.reason}); retrying in ${Math.round(delay / 1000)} s.`,
      );
      this.schedule(Math.min(delay, this.maxBackoffMs));
    }
    return outcome;
  }

  private computeDelay(): number {
    const base = this.options.getIntervalMs() * (this.nearLimit ? 2 : 1);
    const backoff = base * 2 ** this.consecutiveFailures;
    return Math.min(backoff, this.maxBackoffMs);
  }
}
