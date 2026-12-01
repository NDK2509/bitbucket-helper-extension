import { matchesIdentifier } from '../api/identity';
import { MAX_APPROVALS, ruleHasCondition } from '../api/mergeRule';
import type { MergePolicy, MergeRule, MergeRuleOverride } from '../api/mergeRule';
import type { KnownPerson } from '../api/people';
import type { BitbucketUser } from '../api/types';

/** Total approvals asked when the user configured nothing. */
export const DEFAULT_MIN_APPROVALS = 2;

/** What the settings hold, before validation. `undefined` means "not set by the user". */
export interface RawMergeSettings {
  enabled: boolean;
  requiredOnlyWhenReviewer: boolean;
  requiredApprovers: unknown;
  /** `minApprovals` as the user wrote it in any scope (not the contributed default). */
  minApprovals: unknown;
  /** The deprecated `minOtherApprovals` as the user wrote it (not the contributed default). */
  minOtherApprovals: unknown;
  rules: unknown;
}

export interface ParsedMergePolicy {
  policy: MergePolicy;
  /** Short, user-facing problems with the configuration; empty when it is sound. */
  issues: string[];
}

/** Trimmed, non-empty, case-insensitively de-duplicated names; non-strings are dropped. A lone string counts as one name. */
export function parsePeople(values: unknown): string[] {
  const seen = new Set<string>();
  const people: string[] = [];
  for (const value of Array.isArray(values) ? values : typeof values === 'string' ? [values] : []) {
    const name = typeof value === 'string' ? value.trim() : '';
    if (name && !seen.has(name.toLowerCase())) {
      seen.add(name.toLowerCase());
      people.push(name);
    }
  }
  return people;
}

/** A whole number of approvals within 0..MAX_APPROVALS; `issue` says what was wrong. */
export function parseApprovalCount(
  value: unknown,
  fallback: number,
  setting: string,
): { count: number; issue?: string } {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return { count: fallback, issue: `${setting} must be a number; using ${fallback}.` };
  }
  const whole = Math.floor(value);
  const count = Math.min(Math.max(whole, 0), MAX_APPROVALS);
  return count === value
    ? { count }
    : {
        count,
        issue: `${setting} must be a whole number from 0 to ${MAX_APPROVALS}; using ${count}.`,
      };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** `anyOf` people who are also required would double-count; the requirement already covers them. */
function withoutRedundantAnyOf(required: string[], anyOf: string[]): string[] {
  const requiredNames = new Set(required.map((r) => r.toLowerCase()));
  return anyOf.some((a) => requiredNames.has(a.toLowerCase())) ? [] : anyOf;
}

function parseOverrides(values: unknown, global: MergeRule, issues: string[]): MergeRuleOverride[] {
  if (values === undefined || values === null) {
    return [];
  }
  if (!Array.isArray(values)) {
    issues.push('bitbucketPr.mergeReady.rules must be a list; ignoring it.');
    return [];
  }
  const overrides: MergeRuleOverride[] = [];
  values.forEach((entry: unknown, index) => {
    const where = `bitbucketPr.mergeReady.rules[${index}]`;
    const repo = isRecord(entry) && typeof entry['repo'] === 'string' ? entry['repo'].trim() : '';
    if (!isRecord(entry) || !/^[^/\s]+\/[^/\s]+$/.test(repo) || repo.length > 200) {
      issues.push(
        `${where} ignored: "repo" must look like workspace/repo (wildcards * and ? allowed).`,
      );
      return;
    }
    let minApprovals = global.minApprovals;
    if (entry['minApprovals'] !== undefined) {
      const parsed = parseApprovalCount(
        entry['minApprovals'],
        global.minApprovals,
        `${where}.minApprovals`,
      );
      minApprovals = parsed.count;
      if (parsed.issue) {
        issues.push(parsed.issue);
      }
    }
    const requiredApprovers =
      entry['requiredApprovers'] === undefined
        ? global.requiredApprovers
        : parsePeople(entry['requiredApprovers']);
    overrides.push({
      repo,
      minApprovals,
      requiredApprovers,
      anyOf: withoutRedundantAnyOf(requiredApprovers, parsePeople(entry['anyOf'])),
    });
  });
  return overrides;
}

/**
 * Turns the settings into the effective policy:
 * - `minApprovals` is the TOTAL number of approvers (the author and I not counted), required
 *   approvers included. When the user never set it but set the deprecated
 *   `minOtherApprovals` (approvals from people beyond the required ones), the total is
 *   `required.length + minOtherApprovals`, which reproduces the old behaviour exactly.
 * - Overrides inherit `minApprovals` and `requiredApprovers` they do not state.
 * Nothing is thrown: invalid parts are dropped or clamped and described in `issues`.
 */
export function parseMergePolicy(raw: RawMergeSettings): ParsedMergePolicy {
  const issues: string[] = [];
  const requiredApprovers = parsePeople(raw.requiredApprovers);

  let minApprovals = DEFAULT_MIN_APPROVALS;
  if (raw.minApprovals !== undefined) {
    const parsed = parseApprovalCount(
      raw.minApprovals,
      DEFAULT_MIN_APPROVALS,
      'bitbucketPr.mergeReady.minApprovals',
    );
    minApprovals = parsed.count;
    if (parsed.issue) {
      issues.push(parsed.issue);
    }
  } else if (raw.minOtherApprovals !== undefined) {
    const parsed = parseApprovalCount(
      raw.minOtherApprovals,
      0,
      'bitbucketPr.mergeReady.minOtherApprovals',
    );
    minApprovals = Math.min(requiredApprovers.length + parsed.count, MAX_APPROVALS);
    issues.push(
      `bitbucketPr.mergeReady.minOtherApprovals is deprecated; it is read as ${minApprovals} ` +
        `approval(s) in total (${requiredApprovers.length} required + ${parsed.count}). ` +
        'Set bitbucketPr.mergeReady.minApprovals instead.',
    );
    if (parsed.issue) {
      issues.push(parsed.issue);
    }
  }

  const rule: MergeRule = { minApprovals, requiredApprovers, anyOf: [] };
  const policy: MergePolicy = {
    enabled: raw.enabled,
    requiredOnlyWhenReviewer: raw.requiredOnlyWhenReviewer,
    rule,
    overrides: parseOverrides(raw.rules, rule, issues),
  };

  if (raw.enabled) {
    if (!ruleHasCondition(rule)) {
      issues.push(
        'The merge-ready rule asks for nothing (0 approvals, nobody required), so PRs never turn green. ' +
          'Set minApprovals or add required approvers.',
      );
    } else if (minApprovals < requiredApprovers.length) {
      issues.push(
        `minApprovals (${minApprovals}) is lower than the ${requiredApprovers.length} required approvers; ` +
          `${requiredApprovers.length} approvals are needed.`,
      );
    }
  }
  return { policy, issues };
}

/**
 * You cannot approve your own pull request, so naming yourself as a required approver
 * would keep your PRs from ever turning green.
 */
export function selfRequiredIssues(policy: MergePolicy, me: BitbucketUser | undefined): string[] {
  if (!me || !policy.enabled) {
    return [];
  }
  const rules = [policy.rule, ...policy.overrides];
  const self = rules.flatMap((r) => r.requiredApprovers).find((id) => matchesIdentifier(me, id));
  return self
    ? [
        `You are named as a required approver ("${self}"); you cannot approve your own pull requests.`,
      ]
    : [];
}

/** One entry of the "who must approve" picker. */
export interface ApproverChoice {
  label: string;
  description?: string;
  /** What is written into the settings for this person. */
  identifier: string;
  picked: boolean;
}

/**
 * Picker entries: every person seen on tracked PRs, then names already in the settings that
 * were not seen (so editing the rule never silently drops them). Entries that are
 * currently required start ticked.
 */
export function approverChoices(
  known: readonly KnownPerson[],
  currentlyRequired: readonly string[],
): ApproverChoice[] {
  const current = new Set(currentlyRequired.map((name) => name.toLowerCase()));
  const isCurrent = (person: KnownPerson): boolean =>
    [person.identifier, person.displayName, person.nickname].some(
      (name) => name !== undefined && current.has(name.toLowerCase()),
    );
  const choices: ApproverChoice[] = known.map((person) => ({
    label: person.displayName,
    ...(person.nickname && person.nickname !== person.displayName
      ? { description: person.nickname }
      : {}),
    identifier: person.identifier,
    picked: isCurrent(person),
  }));
  const listed = (name: string): boolean =>
    known.some((p) =>
      [p.identifier, p.displayName, p.nickname].some(
        (n) => n?.toLowerCase() === name.toLowerCase(),
      ),
    );
  for (const name of currentlyRequired.filter((n) => !listed(n))) {
    choices.push({
      label: name,
      description: 'from your settings',
      identifier: name,
      picked: true,
    });
  }
  return choices;
}
