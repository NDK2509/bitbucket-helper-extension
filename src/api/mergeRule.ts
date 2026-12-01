import type { RepoRef } from './types';
import { repoKey } from './types';

/** Largest number of approvals a rule may ask for. */
export const MAX_APPROVALS = 20;

/**
 * When a pull request I authored counts as "ready to merge" by approvals.
 * People are identifiers (display name, nickname, account id or uuid; see `matchesIdentifier`).
 */
export interface MergeRule {
  /**
   * Total approvals needed from people other than the author, INCLUDING the required
   * approvers and the `anyOf` one. Raised to what the named people already imply.
   */
  minApprovals: number;
  /** Every one of these people must have approved. */
  requiredApprovers: string[];
  /** At least one of these people must have approved (empty: no such condition). */
  anyOf: string[];
}

/** A rule for the repositories matching `repo` (`workspace/repo`, `*` and `?` wildcards). */
export interface MergeRuleOverride extends MergeRule {
  repo: string;
}

export interface MergePolicy {
  /** `bitbucketPr.mergeReady.enabled`: false means authored PRs never turn green. */
  enabled: boolean;
  /** A required approver who is not a reviewer of this PR is not required there. */
  requiredOnlyWhenReviewer: boolean;
  /** Used where no override matches. */
  rule: MergeRule;
  /** Checked in order; the first match wins. */
  overrides: MergeRuleOverride[];
}

/** Approvals the rule really needs: `minApprovals`, but never fewer than the named people. */
export function effectiveMinApprovals(rule: MergeRule): number {
  return Math.max(
    rule.minApprovals,
    rule.requiredApprovers.length + (rule.anyOf.length > 0 ? 1 : 0),
  );
}

/** A rule that asks for nothing can never be "satisfied" in a meaningful way, so it is off. */
export function ruleHasCondition(rule: MergeRule): boolean {
  return effectiveMinApprovals(rule) > 0;
}

/**
 * Case-insensitive match of `workspace/repo` against a pattern where `*` matches any
 * characters except `/` and `?` matches one character other than `/`.
 */
export function repoMatchesPattern(pattern: string, repo: RepoRef): boolean {
  const source = pattern
    .trim()
    .toLowerCase()
    .split('')
    .map((ch) =>
      ch === '*' ? '[^/]*' : ch === '?' ? '[^/]' : ch.replace(/[.+^${}()|[\]\\]/g, '\\$&'),
    )
    .join('');
  return new RegExp(`^${source}$`).test(repoKey(repo).toLowerCase());
}

/**
 * The rule in force for a repository: the first matching override, else the global rule;
 * undefined when merge-ready is disabled or the rule asks for nothing (an override with
 * `minApprovals: 0` and nobody named turns the feature off for those repositories).
 */
export function mergeRuleFor(policy: MergePolicy, repo: RepoRef): MergeRule | undefined {
  if (!policy.enabled) {
    return undefined;
  }
  const rule = policy.overrides.find((o) => repoMatchesPattern(o.repo, repo)) ?? policy.rule;
  return ruleHasCondition(rule) ? rule : undefined;
}

function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? '' : 's'}`;
}

/** The rule in words, e.g. "2 approvals incl. Rikai.Thoan and one of Ann, Bo". */
export function describeMergeRule(rule: MergeRule): string {
  const named = [
    rule.requiredApprovers.length > 0 ? rule.requiredApprovers.join(', ') : undefined,
    rule.anyOf.length > 0 ? `one of ${rule.anyOf.join(', ')}` : undefined,
  ].filter((part): part is string => part !== undefined);
  const count = plural(effectiveMinApprovals(rule), 'approval');
  return named.length > 0 ? `${count} incl. ${named.join(' and ')}` : count;
}
