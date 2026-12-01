import { effectiveMinApprovals, ruleHasCondition } from './mergeRule';
import type { MergeRule } from './mergeRule';
import { isSameUser, matchesIdentifier, normalizeUuid } from './identity';
import type { BitbucketUser, Participant, PullRequest } from './types';

type UserKeys = Pick<BitbucketUser, 'uuid' | 'accountId'>;

/** What the signed-in user has done as a reviewer of one PR. */
export type MyReview = 'approved' | 'changesRequested' | 'pending';

/** Git conflict state of a PR; absent when Bitbucket could not tell (never read as "clean"). */
export type ConflictState = 'conflicts' | 'clean';

/**
 * My review state from `participants[]` (swagger: user, role, approved, state), or
 * undefined when the payload cannot tell. List responses omit `participants`, and an empty
 * list proves nothing, so only a non-empty list is authoritative; in it, a missing entry
 * for me means I have not reviewed yet. Call it only for PRs where I am a reviewer.
 */
export function myReviewState(
  pr: Pick<PullRequest, 'participants'>,
  me: UserKeys,
): MyReview | undefined {
  if (!pr.participants || pr.participants.length === 0) {
    return undefined;
  }
  const mine = pr.participants.find((p) => isSameUser(p.user, me));
  if (mine?.approved) {
    return 'approved';
  }
  return mine?.changesRequested ? 'changesRequested' : 'pending';
}

export interface MergeReadiness {
  ready: boolean;
  /** Required approvers, as configured, who are still needed. */
  missingRequired: string[];
  /** Required approvers, as configured, who approved. */
  requiredApproved: string[];
  /** People from the rule's `anyOf` list who approved. */
  anyOfApproved: string[];
  /** The rule's `anyOf` list while none of them approved; empty when satisfied or not asked. */
  missingAnyOf: string[];
  /** Approvals by people other than the author and me (required approvers included). */
  approvals: number;
  /** Approvals the rule needs in total (the rule's `minApprovals`, raised to the named people). */
  approvalsNeeded: number;
  /** Approvals still missing once the named people who are missing have approved. */
  moreApprovalsNeeded: number;
  /** Sorted normalized uuids of those approvers: identifies one set of approvals. */
  approverIds: string[];
  /** Display names of people who requested changes; any of them blocks "ready". */
  changesRequestedBy: string[];
  /** Configured people that match no participant of this PR (not added yet, or a misspelt name). */
  unmatched: string[];
}

/**
 * Whether my PR can be merged by the approval rule: every required approver approved, one
 * of `anyOf` did (when given), enough people approved in total (not counting the author
 * and me) and nobody requested changes. Undefined when the rule asks for nothing or
 * `participants` is unknown/empty (list payloads omit it). It says nothing about conflicts,
 * builds, tasks or branch restrictions.
 */
export function mergeReadiness(
  pr: Pick<PullRequest, 'participants' | 'author'>,
  me: UserKeys,
  rule: MergeRule,
  requiredOnlyWhenReviewer = false,
): MergeReadiness | undefined {
  const { participants } = pr;
  if (!participants || participants.length === 0) {
    return undefined;
  }
  const required = requiredOnlyWhenReviewer
    ? rule.requiredApprovers.filter((id) =>
        participants.some((p) => p.isReviewer && matchesIdentifier(p.user, id)),
      )
    : rule.requiredApprovers;
  const applied: MergeRule = { ...rule, requiredApprovers: required };
  if (!ruleHasCondition(applied)) {
    return undefined; // no condition left for this PR: never "ready" by default
  }
  const isCounted = (p: Participant): boolean =>
    p.approved && !isSameUser(p.user, me) && !(pr.author && isSameUser(p.user, pr.author));
  const approvers = participants.filter(isCounted);
  const hasApproved = (id: string): boolean => approvers.some((p) => matchesIdentifier(p.user, id));
  const missingRequired = required.filter((id) => !hasApproved(id));
  const anyOfApproved = rule.anyOf.filter(hasApproved);
  const missingAnyOf = rule.anyOf.length > 0 && anyOfApproved.length === 0 ? rule.anyOf : [];
  const approvalsNeeded = effectiveMinApprovals(applied);
  const changesRequestedBy = participants
    .filter((p) => p.changesRequested && !p.approved)
    .map((p) => p.user.displayName);
  return {
    ready:
      missingRequired.length === 0 &&
      missingAnyOf.length === 0 &&
      approvers.length >= approvalsNeeded &&
      changesRequestedBy.length === 0,
    missingRequired,
    requiredApproved: required.filter(hasApproved),
    anyOfApproved,
    missingAnyOf,
    approvals: approvers.length,
    approvalsNeeded,
    moreApprovalsNeeded: Math.max(
      0,
      approvalsNeeded -
        approvers.length -
        missingRequired.length -
        (missingAnyOf.length > 0 ? 1 : 0),
    ),
    approverIds: approvers.map((p) => normalizeUuid(p.user.uuid)).sort(),
    changesRequestedBy,
    unmatched: [...required, ...rule.anyOf].filter(
      (id) => !participants.some((p) => matchesIdentifier(p.user, id)),
    ),
  };
}
