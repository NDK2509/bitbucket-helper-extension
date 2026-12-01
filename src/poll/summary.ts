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
