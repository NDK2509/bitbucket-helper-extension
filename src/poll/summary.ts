import { oneLine } from '../util/text';
import type { NotificationMode } from '../config/parse';
import type { NewActivity } from '../state/types';

export interface ActivitySummary {
  message: string;
  /** PR keys involved, so the UI can offer "Open Claude Code Session" for a single PR. */
  prKeys: string[];
}

/**
 * One aggregated sentence per poll, e.g. "2 new comments on PR #12, new PR #15".
 * `prNumber` maps a PR key to its number for display.
 */
export function summarizeActivity(
  activity: NewActivity,
  mode: NotificationMode,
  prNumber: (prKey: string) => number | undefined,
): ActivitySummary | undefined {
  if (mode === 'off') {
    return undefined;
  }
  const parts: string[] = [];
  const prKeys = new Set<string>();

  if (mode !== 'commentsOnly') {
    for (const key of activity.newPrs) {
      prKeys.add(key);
      parts.push(`new PR #${prNumber(key) ?? '?'}`);
    }
  }
  if (mode !== 'prsOnly') {
    const perPr = new Map<string, number>();
    for (const { prKey } of activity.newComments) {
      perPr.set(prKey, (perPr.get(prKey) ?? 0) + 1);
    }
    for (const [key, count] of perPr) {
      prKeys.add(key);
      parts.push(`${count} new comment${count === 1 ? '' : 's'} on PR #${prNumber(key) ?? '?'}`);
    }
  }
  if (parts.length === 0) {
    return undefined;
  }
  const shown = parts.slice(0, 3).join(', ');
  const extra = parts.length > 3 ? ` and ${parts.length - 3} more` : '';
  return { message: `Bitbucket: ${shown}${extra}`, prKeys: [...prKeys] };
}

export interface MergeReadyPr {
  id: number;
  title: string;
}

/**
 * The merge-ready notification is a pull-request event, so `commentsOnly` and `off`
 * silence it, as does `bitbucketPr.mergeReady.notify = false`.
 */
export function mergeReadyNotificationsOn(mode: NotificationMode, notify: boolean): boolean {
  return notify && (mode === 'all' || mode === 'prsOnly');
}

/** One PR: "PR #12 Title is ready to merge"; several: one line naming them (first three). */
export function mergeReadyMessage(prs: readonly MergeReadyPr[]): string | undefined {
  const [only] = prs;
  if (!only) {
    return undefined;
  }
  if (prs.length === 1) {
    return `PR #${only.id} ${oneLine(only.title, 80)} is ready to merge`;
  }
  const named = prs
    .slice(0, 3)
    .map((pr) => `#${pr.id}`)
    .join(', ');
  const extra = prs.length > 3 ? ` and ${prs.length - 3} more` : '';
  return `${prs.length} PRs are ready to merge: ${named}${extra}`;
}
