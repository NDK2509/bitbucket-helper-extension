import type { PullRequestComment } from '../api/types';

export interface CommentThread {
  root: PullRequestComment;
  /** Oldest first. */
  replies: PullRequestComment[];
  /** Resolution lives on the thread's root comment. */
  resolved: boolean;
}

function byCreated(a: PullRequestComment, b: PullRequestComment): number {
  return a.createdOn.localeCompare(b.createdOn) || a.id - b.id;
}

/**
 * Groups a flat comment list into threads. A reply is attached to the root found by
 * walking its `parent` chain; replies whose parent is missing (deleted, truncated)
 * become roots of their own so nothing is silently lost.
 */
export function buildThreads(comments: PullRequestComment[]): CommentThread[] {
  const byId = new Map(comments.map((c) => [c.id, c]));

  const rootIdOf = (comment: PullRequestComment): number => {
    const seen = new Set<number>([comment.id]);
    let current = comment;
    while (current.parentId !== undefined) {
      const parent = byId.get(current.parentId);
      if (!parent || seen.has(parent.id)) {
        break;
      }
      seen.add(parent.id);
      current = parent;
    }
    return current.id;
  };

  const threads = new Map<number, CommentThread>();
  for (const comment of [...comments].sort(byCreated)) {
    const rootId = rootIdOf(comment);
    if (rootId === comment.id) {
      threads.set(comment.id, { root: comment, replies: [], resolved: comment.resolved });
    }
  }
  for (const comment of [...comments].sort(byCreated)) {
    const rootId = rootIdOf(comment);
    if (rootId === comment.id) {
      continue;
    }
    const thread = threads.get(rootId);
    if (thread) {
      thread.replies.push(comment);
    } else {
      // Only reachable with a malformed parent cycle: keep the comment visible.
      threads.set(comment.id, { root: comment, replies: [], resolved: comment.resolved });
    }
  }
  return [...threads.values()];
}
