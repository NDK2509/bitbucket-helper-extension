import { isSameUser } from '../api/identity';
import type { Logger } from '../util/logger';
import { MAX_TRACKED_COMMENTS, PR_PRUNE_AFTER_MS, STATE_VERSION } from './types';
import type {
  IdentityState,
  KeyValueStore,
  NewActivity,
  ObservedPr,
  PersistedState,
  PrState,
} from './types';

export const STATE_KEY = 'bitbucketPr.state';

function emptyState(): PersistedState {
  return { version: STATE_VERSION, repos: {}, prs: {} };
}

function isPersistedState(value: unknown): value is PersistedState {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const candidate = value as Partial<PersistedState>;
  return (
    candidate.version === STATE_VERSION &&
    typeof candidate.repos === 'object' &&
    candidate.repos !== null &&
    typeof candidate.prs === 'object' &&
    candidate.prs !== null
  );
}

/**
 * Persistent read/unread bookkeeping. Holds the state in memory, writes the whole
 * (small) document through `flush()`. Unknown or corrupt stored state is reset.
 */
export class StateStore {
  private state: PersistedState;
  private dirty = false;

  constructor(
    private readonly storage: KeyValueStore,
    private readonly log: Logger,
  ) {
    const stored = storage.get<unknown>(STATE_KEY);
    if (stored === undefined) {
      this.state = emptyState();
    } else if (isPersistedState(stored)) {
      this.state = structuredClone(stored);
    } else {
      // Migration stub: future versions convert here; unknown shapes are reset.
      log.warn('Stored state has an unknown version or shape; resetting it.');
      this.state = emptyState();
      this.dirty = true;
    }
  }

  get identity(): IdentityState | undefined {
    return this.state.identity;
  }

  /** Records who is signed in. A different account starts from a clean state. */
  setIdentity(identity: IdentityState): void {
    if (this.state.identity && !isSameUser(this.state.identity, identity)) {
      this.log.info('Signed in with a different account; clearing tracked state.');
      this.state = emptyState();
    }
    this.state.identity = identity;
    this.dirty = true;
  }

  getPr(key: string): PrState | undefined {
    return this.state.prs[key];
  }

  isBaselined(scope: string): boolean {
    return this.state.repos[scope]?.baselined === true;
  }

  /**
   * Folds one poll into the state and reports what is new. `visitedScopes` are the
   * repositories / workspace queries that were listed successfully in this poll.
   * The first visit of a scope only baselines it (everything read); a PR reachable
   * through several scopes is baselined only if none of them was baselined before.
   * Comments on a PR seen for the first time are baselined as read; only the PR itself
   * is new. Comments by the signed-in user are never new. Deduplication is by comment id.
   */
  recordPoll(
    visitedScopes: string | readonly string[],
    observed: ObservedPr[],
    now: Date,
  ): NewActivity {
    const visited = typeof visitedScopes === 'string' ? [visitedScopes] : visitedScopes;
    const activity: NewActivity = { newPrs: [], newComments: [] };
    const me = this.state.identity;
    const nowIso = now.toISOString();

    for (const pr of observed) {
      const baselining = !(pr.scopes ?? visited).some((scope) => this.isBaselined(scope));
      const known = this.state.prs[pr.key];
      if (!known) {
        const created: PrState = {
          updatedOn: pr.updatedOn,
          commentCount: pr.commentCount,
          read: baselining,
          lastSeenAt: nowIso,
          comments: {},
        };
        for (const comment of pr.comments ?? []) {
          created.comments[String(comment.id)] = { read: true };
        }
        this.state.prs[pr.key] = created;
        if (!baselining) {
          activity.newPrs.push(pr.key);
        }
        continue;
      }

      known.updatedOn = pr.updatedOn;
      known.commentCount = pr.commentCount;
      known.lastSeenAt = nowIso;
      for (const comment of pr.comments ?? []) {
        const id = String(comment.id);
        if (known.comments[id]) {
          continue;
        }
        const own =
          me !== undefined &&
          comment.authorUuid !== undefined &&
          isSameUser(me, { uuid: comment.authorUuid });
        known.comments[id] = { read: baselining || own };
        if (!baselining && !own) {
          activity.newComments.push({ prKey: pr.key, commentId: comment.id });
        }
      }
    }

    for (const scope of visited) {
      this.state.repos[scope] = { baselined: true, lastPollAt: nowIso };
    }
    this.prune(now);
    this.dirty = true;
    return activity;
  }

  getMergeReadyMark(key: string): string[] | undefined {
    return this.state.prs[key]?.mergeReady;
  }

  /** Remembers the merge-ready judgement of a tracked PR; ignored for PRs the state does not know. */
  setMergeReadyMark(key: string, mark: string[] | undefined): void {
    const pr = this.state.prs[key];
    if (pr && JSON.stringify(pr.mergeReady) !== JSON.stringify(mark)) {
      if (mark === undefined) {
        delete pr.mergeReady;
      } else {
        pr.mergeReady = mark;
      }
      this.dirty = true;
    }
  }

  isPrUnread(key: string): boolean {
    return this.state.prs[key]?.read === false;
  }

  isCommentUnread(prKey: string, commentId: number): boolean {
    return this.state.prs[prKey]?.comments[String(commentId)]?.read === false;
  }

  unreadCommentCount(prKey: string): number {
    const pr = this.state.prs[prKey];
    return pr ? Object.values(pr.comments).filter((c) => !c.read).length : 0;
  }

  /** Unread PRs plus unread comments, optionally restricted to a set of PR keys. */
  unreadTotal(prKeys?: Iterable<string>): number {
    const keys = prKeys ? [...prKeys] : Object.keys(this.state.prs);
    let total = 0;
    for (const key of keys) {
      if (this.isPrUnread(key)) {
        total += 1;
      }
      total += this.unreadCommentCount(key);
    }
    return total;
  }

  markPrRead(key: string): void {
    const pr = this.state.prs[key];
    if (pr && !pr.read) {
      pr.read = true;
      this.dirty = true;
    }
  }

  markCommentsRead(prKey: string, commentIds: number[]): void {
    const pr = this.state.prs[prKey];
    if (!pr) {
      return;
    }
    for (const id of commentIds) {
      const comment = pr.comments[String(id)];
      if (comment && !comment.read) {
        comment.read = true;
        this.dirty = true;
      }
    }
  }

  /** Marks a PR and all of its comments read. */
  markPrAndCommentsRead(key: string): void {
    const pr = this.state.prs[key];
    if (!pr) {
      return;
    }
    this.markPrRead(key);
    this.markCommentsRead(
      key,
      Object.keys(pr.comments).map((id) => Number(id)),
    );
  }

  markAllRead(): void {
    for (const key of Object.keys(this.state.prs)) {
      this.markPrAndCommentsRead(key);
    }
  }

  async flush(): Promise<void> {
    if (!this.dirty) {
      return;
    }
    this.dirty = false;
    await this.storage.update(STATE_KEY, this.state);
  }

  /** Drops PRs not seen for 14 days, then oldest PRs while over the comment cap. */
  private prune(now: Date): void {
    const cutoff = now.getTime() - PR_PRUNE_AFTER_MS;
    for (const [key, pr] of Object.entries(this.state.prs)) {
      if (Date.parse(pr.lastSeenAt) < cutoff) {
        delete this.state.prs[key];
      }
    }
    let total = Object.values(this.state.prs).reduce(
      (sum, pr) => sum + Object.keys(pr.comments).length,
      0,
    );
    if (total <= MAX_TRACKED_COMMENTS) {
      return;
    }
    const oldestFirst = Object.entries(this.state.prs).sort(
      ([, a], [, b]) => Date.parse(a.lastSeenAt) - Date.parse(b.lastSeenAt),
    );
    for (const [key, pr] of oldestFirst) {
      if (total <= MAX_TRACKED_COMMENTS) {
        break;
      }
      total -= Object.keys(pr.comments).length;
      delete this.state.prs[key];
    }
  }
}
