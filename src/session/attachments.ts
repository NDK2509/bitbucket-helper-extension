import type { RepoSnapshot } from '../poll/pollEngine';
import { buildThreads } from '../poll/threads';
import type { CommentThread } from '../poll/threads';
import type { KeyValueStore } from '../state/types';

export const ATTACHMENTS_KEY = 'bitbucketPr.claudeAttachments';

/** Upper bound per PR so a corrupted store cannot grow without limit. */
const MAX_ATTACHMENTS_PER_PR = 500;

/** What a poll currently shows about one PR, as far as pruning is concerned. */
export interface LivePr {
  /** Root comment ids of the PR's threads. */
  threadRootIds: ReadonlySet<number>;
  /** False when comments were cut off (so a missing id is not proof the comment is gone). */
  complete: boolean;
}

export interface LiveView {
  /** `workspace/repo` of every repository that was fetched without error. */
  healthyRepos: ReadonlySet<string>;
  prs: ReadonlyMap<string, LivePr>;
}

/** The part of a poll the pruning needs; repositories whose last poll failed are left alone. */
export function liveViewOf(snapshots: RepoSnapshot[]): LiveView {
  const healthyRepos = new Set<string>();
  const prs = new Map<string, LivePr>();
  for (const snapshot of snapshots) {
    if (snapshot.error) {
      continue; // `prs` is stale data there: neither keep nor drop anything based on it
    }
    healthyRepos.add(`${snapshot.repo.workspace}/${snapshot.repo.slug}`);
    for (const pr of snapshot.prs) {
      prs.set(pr.key, {
        threadRootIds: new Set(buildThreads(pr.comments).map((t) => t.root.id)),
        complete: !pr.commentsTruncated,
      });
    }
  }
  return { healthyRepos, prs };
}

function repoOfPrKey(prKey: string): string {
  const hash = prKey.lastIndexOf('#');
  return hash < 0 ? prKey : prKey.slice(0, hash);
}

function isCommentId(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

/**
 * Comments the user attached to a PR for the next Claude session, as thread root comment
 * ids per PR key (`workspace/repo#id`). Only ids are stored, never comment text.
 */
export class AttachmentStore {
  constructor(private readonly storage: KeyValueStore) {}

  /** Attached root comment ids of a PR, ascending. */
  ids(prKey: string): number[] {
    return this.all().get(prKey) ?? [];
  }

  has(prKey: string, rootId: number): boolean {
    return this.ids(prKey).includes(rootId);
  }

  count(prKey: string): number {
    return this.ids(prKey).length;
  }

  /** Adds ids; returns how many were new. */
  async attach(prKey: string, rootIds: Iterable<number>): Promise<number> {
    const all = this.all();
    const merged = new Set(all.get(prKey) ?? []);
    const before = merged.size;
    for (const id of rootIds) {
      if (merged.size < MAX_ATTACHMENTS_PER_PR) {
        merged.add(id);
      }
    }
    if (merged.size === before) {
      return 0;
    }
    all.set(
      prKey,
      [...merged].sort((a, b) => a - b),
    );
    await this.save(all);
    return merged.size - before;
  }

  /** Removes ids; returns how many were attached. */
  async detach(prKey: string, rootIds: Iterable<number>): Promise<number> {
    const all = this.all();
    const current = all.get(prKey) ?? [];
    const drop = new Set(rootIds);
    const kept = current.filter((id) => !drop.has(id));
    if (kept.length === current.length) {
      return 0;
    }
    if (kept.length === 0) {
      all.delete(prKey);
    } else {
      all.set(prKey, kept);
    }
    await this.save(all);
    return current.length - kept.length;
  }

  /** Flips one attachment; returns whether the comment is attached afterwards. */
  async toggle(prKey: string, rootId: number): Promise<boolean> {
    if (this.has(prKey, rootId)) {
      await this.detach(prKey, [rootId]);
      return false;
    }
    await this.attach(prKey, [rootId]);
    return true;
  }

  async clear(prKey: string): Promise<void> {
    await this.detach(prKey, this.ids(prKey));
  }

  /**
   * Drops attachments whose PR or comment is gone. Repositories that failed to load, and
   * PRs whose comment list was cut off, are never pruned on that evidence. Returns whether
   * anything was removed.
   */
  async prune(live: LiveView): Promise<boolean> {
    const all = this.all();
    let changed = false;
    for (const [prKey, ids] of [...all]) {
      if (!live.healthyRepos.has(repoOfPrKey(prKey))) {
        continue;
      }
      const pr = live.prs.get(prKey);
      const kept = !pr ? [] : pr.complete ? ids.filter((id) => pr.threadRootIds.has(id)) : ids;
      if (kept.length === ids.length) {
        continue;
      }
      changed = true;
      if (kept.length === 0) {
        all.delete(prKey);
      } else {
        all.set(prKey, kept);
      }
    }
    if (changed) {
      await this.save(all);
    }
    return changed;
  }

  /** Tolerates a missing or damaged value: anything unexpected is ignored. */
  private all(): Map<string, number[]> {
    const stored = this.storage.get<unknown>(ATTACHMENTS_KEY);
    const result = new Map<string, number[]>();
    if (typeof stored !== 'object' || stored === null || Array.isArray(stored)) {
      return result;
    }
    for (const [prKey, value] of Object.entries(stored)) {
      if (!Array.isArray(value)) {
        continue;
      }
      const ids = [...new Set(value.filter(isCommentId))].sort((a, b) => a - b);
      if (ids.length > 0) {
        result.set(prKey, ids.slice(0, MAX_ATTACHMENTS_PER_PR));
      }
    }
    return result;
  }

  private async save(all: Map<string, number[]>): Promise<void> {
    await this.storage.update(ATTACHMENTS_KEY, Object.fromEntries(all));
  }
}

/** Threads whose root comment is attached, in the order given. */
export function attachedThreads(
  threads: CommentThread[],
  attachedRootIds: readonly number[],
): CommentThread[] {
  const wanted = new Set(attachedRootIds);
  return threads.filter((t) => wanted.has(t.root.id));
}

export function unresolvedThreads(threads: CommentThread[]): CommentThread[] {
  return threads.filter((t) => !t.resolved);
}
