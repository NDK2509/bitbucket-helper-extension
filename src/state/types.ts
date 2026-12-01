export const STATE_VERSION = 1;

export interface CommentState {
  read: boolean;
}

export interface PrState {
  updatedOn: string;
  commentCount: number;
  /** False only for a PR that appeared after the repository was baselined. */
  read: boolean;
  lastSeenAt: string;
  comments: Record<string, CommentState>;
  /** Merge-ready bookkeeping (see `MergeReadyMark`); only for PRs I authored. */
  mergeReady?: string[];
}

/** A baseline scope: an explicit repository (`ws/repo`) or a workspace query (`workspace:ws`). */
export interface RepoState {
  baselined: boolean;
  lastPollAt?: string;
}

export interface IdentityState {
  uuid: string;
  displayName: string;
  accountId?: string;
}

export interface PersistedState {
  version: number;
  identity?: IdentityState;
  repos: Record<string, RepoState>;
  prs: Record<string, PrState>;
}

/** One PR as seen in a poll. `comments` is undefined when comments were not refetched. */
export interface ObservedPr {
  key: string;
  updatedOn: string;
  commentCount: number;
  comments?: { id: number; authorUuid?: string }[];
  /**
   * Scopes that listed this PR. It is baselined only when none of them was baselined
   * before; defaults to every scope visited in the poll.
   */
  scopes?: readonly string[];
}

export interface NewActivity {
  newPrs: string[];
  newComments: { prKey: string; commentId: number }[];
}

/** Subset of `vscode.Memento` so state can be unit-tested without VS Code. */
export interface KeyValueStore {
  get<T>(key: string): T | undefined;
  update(key: string, value: unknown): PromiseLike<void>;
}

export const PR_PRUNE_AFTER_MS = 14 * 24 * 60 * 60 * 1000;
export const MAX_TRACKED_COMMENTS = 5000;
