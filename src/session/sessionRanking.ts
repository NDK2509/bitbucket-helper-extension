import * as path from 'node:path';
import { isInside } from './cwd';
import type { SessionSummary } from './sessionIndex';

export interface RankContext {
  /** Source branch of the pull request being linked. */
  sourceBranch?: string;
  /** Open workspace folders (absolute paths). */
  workspaceFolders: string[];
}

export interface RankedSession {
  session: SessionSummary;
  /** The session ran on the PR's source branch (at its start or at its end). */
  branchMatch: boolean;
  /** The session's working directory is inside an open workspace folder. */
  inWorkspace: boolean;
}

/**
 * Branch matches first, then sessions run inside the workspace, then everything else;
 * newest first inside each group.
 */
export function rankSessions(sessions: SessionSummary[], context: RankContext): RankedSession[] {
  const source = context.sourceBranch?.trim();
  const ranked = sessions.map((session) => ({
    session,
    branchMatch: !!source && (session.gitBranch === source || session.startBranch === source),
    inWorkspace:
      session.cwd !== undefined &&
      context.workspaceFolders.some((folder) => isInside(session.cwd as string, folder)),
  }));
  const tier = (r: RankedSession): number => (r.branchMatch ? 0 : r.inWorkspace ? 1 : 2);
  return ranked.sort((a, b) => tier(a) - tier(b) || b.session.modifiedAt - a.session.modifiedAt);
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** "just now", "5 min ago", "3 h ago", "2 d ago", "4 mo ago", "2 y ago". */
export function formatRelativeTime(thenMs: number, nowMs: number): string {
  const age = Math.max(0, nowMs - thenMs);
  if (age < MINUTE) {
    return 'just now';
  }
  if (age < HOUR) {
    return `${Math.floor(age / MINUTE)} min ago`;
  }
  if (age < DAY) {
    return `${Math.floor(age / HOUR)} h ago`;
  }
  if (age < 30 * DAY) {
    return `${Math.floor(age / DAY)} d ago`;
  }
  if (age < 365 * DAY) {
    return `${Math.floor(age / (30 * DAY))} mo ago`;
  }
  return `${Math.floor(age / (365 * DAY))} y ago`;
}

/** Replaces the home directory prefix with `~` for display. */
export function shortenPath(target: string, homeDir: string): string {
  if (!homeDir || !path.isAbsolute(homeDir) || !isInside(target, homeDir)) {
    return target;
  }
  const relative = path.relative(path.resolve(homeDir), path.resolve(target));
  return relative === '' ? '~' : `~${path.sep}${relative}`;
}
