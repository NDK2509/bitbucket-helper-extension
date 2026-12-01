import { describeMergeRule } from '../api/mergeRule';
import type { MergeRule } from '../api/mergeRule';
import type { ConflictState, MergeReadiness, MyReview } from '../api/review';
import type { Role } from '../poll/sources';

/** Colour of the status dot on a PR node. */
export type PrStatus = 'red' | 'yellow' | 'green';

export interface PrStatusInput {
  role: Role;
  draft: boolean;
  /** Reviewer PRs: what I did; undefined while Bitbucket has not told. */
  review?: MyReview | undefined;
  /** Authored PRs: the approval rule's verdict; undefined when the rule is off or approvals are unknown. */
  mergeReadiness?: MergeReadiness | undefined;
  /** Authored PRs: the rule in force; undefined when merge-ready is off for this PR. */
  mergeRule?: MergeRule | undefined;
  /** Authored PRs: undefined means unknown, which never counts as "clean". */
  conflict?: ConflictState | undefined;
  /** Unread comments by other people (my own comments are never unread). */
  unreadComments: number;
  /** The PR itself is new and has not been opened or marked read. */
  unseen: boolean;
}

interface Reason {
  status: PrStatus;
  text: string;
}

function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? '' : 's'}`;
}

function approvedBy(readiness: MergeReadiness): string {
  const named = [...readiness.requiredApproved, ...readiness.anyOfApproved];
  const others = Math.max(0, readiness.approvals - named.length);
  const parts = [
    named.length > 0 ? named.join(', ') : undefined,
    others > 0 ? plural(others, 'other') : undefined,
  ].filter((p): p is string => p !== undefined);
  return `approved by ${parts.join(' and ')}`;
}

/**
 * Every reason a dot applies, strongest first (red, then yellow, then green). The first
 * one decides the dot; the others are listed as "Also" in the tooltip.
 * - red: unread comments from other people, except on a PR I review and approved: there
 *   my approval wins and unread comments never turn the dot red (they are counted in the
 *   green reason);
 * - yellow: the PR is unseen (not on a PR I review and approved); a merge conflict (authored
 *   PRs); I review it and have neither approved nor requested changes (reviewer PRs);
 * - green: an authored PR that is ready to merge (rule satisfied, conflict state known
 *   and clean, not a draft); a PR I review and approved.
 * Unknown data (approvals, conflict state) is never a reason: no yellow and no green from it.
 */
function reasonsFor(input: PrStatusInput): Reason[] {
  const reasons: Reason[] = [];
  // A reviewer who approved is done with the PR: green wins over unread comments (user rule).
  const approvedAsReviewer = input.role !== 'author' && input.review === 'approved';
  if (input.unreadComments > 0 && !approvedAsReviewer) {
    reasons.push({ status: 'red', text: plural(input.unreadComments, 'unread comment') });
  }
  if (input.unseen && !approvedAsReviewer) {
    reasons.push({ status: 'yellow', text: 'new pull request' });
  }
  if (input.role === 'author') {
    if (input.conflict === 'conflicts') {
      reasons.push({ status: 'yellow', text: 'merge conflict' });
    }
    const readiness = input.mergeReadiness;
    if (readiness?.ready && input.conflict === 'clean' && !input.draft) {
      reasons.push({ status: 'green', text: `ready to merge: ${approvedBy(readiness)}` });
    }
  } else if (input.review === 'pending') {
    reasons.push({ status: 'yellow', text: 'awaiting your review' });
  } else if (input.review === 'approved') {
    reasons.push({
      status: 'green',
      text:
        input.unreadComments > 0
          ? `you approved; ${plural(input.unreadComments, 'unread comment')} not counted`
          : 'you approved this PR',
    });
  }
  return reasons;
}

/** The dot colour (precedence red > yellow > green), or undefined when nothing applies. */
export function prStatus(input: PrStatusInput): PrStatus | undefined {
  return reasonsFor(input)[0]?.status;
}

/** Short reasons without colour words, for the screen-reader label. */
export function prStatusReasons(input: PrStatusInput): string[] {
  return reasonsFor(input).map((r) => r.text);
}

function waitingFor(readiness: MergeReadiness): string[] {
  return [
    ...readiness.missingRequired,
    ...(readiness.missingAnyOf.length > 0 ? [`one of ${readiness.missingAnyOf.join(', ')}`] : []),
    ...(readiness.moreApprovalsNeeded > 0
      ? [plural(readiness.moreApprovalsNeeded, 'more approval')]
      : []),
  ];
}

function authoredNotes(input: PrStatusInput): string[] {
  const { mergeRule: rule, mergeReadiness: readiness } = input;
  const notes = rule ? [`Rule: ${describeMergeRule(rule)}`] : [];
  if (!readiness) {
    return rule ? [...notes, 'Merge status not loaded yet'] : notes;
  }
  if (readiness.changesRequestedBy.length > 0) {
    notes.push(`Changes requested by ${readiness.changesRequestedBy.join(', ')}`);
  }
  const waiting = waitingFor(readiness);
  if (waiting.length > 0) {
    notes.push(`Waiting for: ${waiting.join(', ')}`);
  }
  const missingNames = [...readiness.missingRequired, ...readiness.missingAnyOf];
  const unmatched = readiness.unmatched.filter((id) => missingNames.includes(id));
  if (unmatched.length > 0) {
    notes.push(
      `No participant matches: ${unmatched.join(', ')} (not added yet, or spelt differently)`,
    );
  }
  if (readiness.ready) {
    if (input.conflict === 'conflicts') {
      notes.push(`${approvedBy(readiness)}, but the merge conflict blocks merging`);
    } else if (input.conflict === undefined) {
      notes.push('Conflict status not loaded yet');
    }
    if (input.draft) {
      notes.push('Draft: not shown as ready to merge');
    }
  }
  return notes;
}

/**
 * Tooltip lines (colour is never the only signal): the dot line `<Colour> dot - <reason>`,
 * the suppressed reasons as "Also: ...", then facts that explain the absence of a dot.
 */
export function prStatusLines(input: PrStatusInput): string[] {
  const [first, ...rest] = reasonsFor(input);
  const lines: string[] = [];
  if (first) {
    lines.push(`${first.status[0]?.toUpperCase()}${first.status.slice(1)} dot - ${first.text}`);
  }
  lines.push(...rest.map((r) => `Also: ${r.text}`));
  if (input.role === 'author') {
    lines.push(...authoredNotes(input));
  } else if (input.review === 'changesRequested') {
    lines.push('You requested changes');
  } else if (input.review === undefined) {
    lines.push(
      input.unreadComments > 0
        ? 'Review status not loaded yet (if you approved, the dot turns green once it loads)'
        : 'Review status not loaded yet',
    );
  }
  if ([first, ...rest].some((r) => r?.status === 'green' && input.role === 'author')) {
    lines.push('Based on approvals and conflicts only');
  }
  return lines;
}
