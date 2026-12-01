import type { MergeReadiness, ConflictState } from '../api/review';
import type { PullRequest } from '../api/types';
import type { Role } from './sources';

/** Whether a PR I authored is merge-ready right now, as far as the data tells. */
export type MergeVerdict =
  { state: 'unknown' } | { state: 'notReady' } | { state: 'ready'; approvers: string[] };

export interface MergeVerdictInput {
  role: Role;
  pr: Pick<PullRequest, 'draft'>;
  mergeReadiness?: MergeReadiness | undefined;
  conflict?: ConflictState | undefined;
}

/**
 * The same condition as the green dot, minus unread comments: the approval rule is
 * satisfied, the conflict state is known and clean, and the PR is not a draft. Missing
 * approvals or an unknown conflict state are `unknown`, never "not ready", so a failed
 * refresh neither alerts nor re-arms. Undefined for PRs I did not author.
 */
export function mergeVerdict(input: MergeVerdictInput): MergeVerdict | undefined {
  if (input.role !== 'author') {
    return undefined;
  }
  const { mergeReadiness: readiness, conflict } = input;
  if (!readiness || !conflict) {
    return { state: 'unknown' };
  }
  return readiness.ready && conflict === 'clean' && !input.pr.draft
    ? { state: 'ready', approvers: readiness.approverIds }
    : { state: 'notReady' };
}

/**
 * What is remembered per PR: absent = never judged; `[]` = judged not ready (armed);
 * otherwise the approvers (normalized uuids) present when it was last judged ready.
 */
export type MergeReadyMark = string[];

/**
 * One step of the transition detector. A notification is due only when a PR that was
 * judged not ready becomes ready. A PR first judged already ready is remembered without
 * a notification (no spam for what existed before, e.g. after the first run or a restart),
 * and a PR that stays ready, even with a changed set of approvers, is not announced again.
 * It re-arms as soon as it is judged not ready (changes requested, approvals reset, a conflict).
 */
export function nextMergeReadyMark(
  previous: MergeReadyMark | undefined,
  verdict: MergeVerdict,
): { alert: boolean; mark: MergeReadyMark | undefined } {
  switch (verdict.state) {
    case 'unknown':
      return { alert: false, mark: previous };
    case 'notReady':
      return { alert: false, mark: [] };
    case 'ready':
      return { alert: previous !== undefined && previous.length === 0, mark: verdict.approvers };
  }
}
