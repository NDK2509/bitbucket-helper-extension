import { sameDirectory } from './cwd';
import type { SessionSummary } from './sessionIndex';

/**
 * Finding the session a Claude Code extension tab created. The extension gives no handle to
 * the new session and writes its transcript only once the first message is sent, so the
 * transcript directory is watched for a new file for a while. Only file names, the working
 * directory and the branch of those new transcripts are used, so a changed file format at
 * worst means "nothing found" and the user links the session by hand.
 */

export interface DiscoveryExpectation {
  /** Folders the new session may have run in (the chosen folder and the one the extension uses). */
  cwds: readonly string[];
  /** Source branch of the pull request. */
  sourceBranch: string;
}

export type DiscoveryVerdict =
  | { kind: 'none' }
  /** Safe to link without asking: the only candidate, in the right folder, on the PR branch. */
  | { kind: 'auto'; session: SessionSummary }
  /** One or more candidates the user should confirm (newest first). */
  | { kind: 'ask'; sessions: SessionSummary[] };

/** A candidate must have recorded a working directory, and it must be one of the expected folders. */
export function cwdMatches(session: SessionSummary, expectation: DiscoveryExpectation): boolean {
  const { cwd } = session;
  return cwd !== undefined && expectation.cwds.some((expected) => sameDirectory(cwd, expected));
}

export function judgeCandidates(
  candidates: readonly SessionSummary[],
  expectation: DiscoveryExpectation,
  autoLink: boolean,
): DiscoveryVerdict {
  const matching = candidates
    .filter((session) => cwdMatches(session, expectation))
    .sort((a, b) => b.modifiedAt - a.modifiedAt);
  const [only] = matching;
  if (!only) {
    return { kind: 'none' };
  }
  if (
    autoLink &&
    matching.length === 1 &&
    only.gitBranch === expectation.sourceBranch &&
    only.startBranch === undefined
  ) {
    return { kind: 'auto', session: only };
  }
  return { kind: 'ask', sessions: matching };
}

export interface WatchOptions {
  /** Sessions that appeared since the launch (see `listSessionsSince`). */
  scan: () => Promise<SessionSummary[]>;
  expectation: DiscoveryExpectation;
  intervalMs: number;
  windowMs: number;
  /** After the first candidate shows up, wait this long so a second one can be noticed too. */
  settleMs: number;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  signal?: AbortSignal;
}

/**
 * Polls until a session with a matching folder appears (then waits `settleMs` and scans once
 * more), the window ends, or the signal aborts. Returns every matching candidate found;
 * empty when none appeared. A failing scan counts as "nothing yet".
 */
export async function watchForNewSessions(options: WatchOptions): Promise<SessionSummary[]> {
  const deadline = options.now() + options.windowMs;
  const scan = async (): Promise<SessionSummary[]> => {
    try {
      return (await options.scan()).filter((s) => cwdMatches(s, options.expectation));
    } catch {
      return [];
    }
  };
  while (!options.signal?.aborted) {
    const found = await scan();
    if (found.length > 0) {
      await options.sleep(options.settleMs);
      return options.signal?.aborted ? [] : scan();
    }
    if (options.now() + options.intervalMs > deadline) {
      return [];
    }
    await options.sleep(options.intervalMs);
  }
  return [];
}
