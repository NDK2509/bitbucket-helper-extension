import { describe, expect, it } from 'vitest';
import {
  describeMergeRule,
  effectiveMinApprovals,
  mergeRuleFor,
  repoMatchesPattern,
  ruleHasCondition,
} from '../../../src/api/mergeRule';
import type { MergePolicy, MergeRule } from '../../../src/api/mergeRule';

const repo = (workspace: string, slug: string) => ({ workspace, slug });
const rule = (over: Partial<MergeRule> = {}): MergeRule => ({
  minApprovals: 2,
  requiredApprovers: ['Rikai.Thoan'],
  anyOf: [],
  ...over,
});
const policy = (over: Partial<MergePolicy> = {}): MergePolicy => ({
  enabled: true,
  requiredOnlyWhenReviewer: false,
  rule: rule(),
  overrides: [],
  ...over,
});

describe('effectiveMinApprovals / ruleHasCondition', () => {
  it('never asks for fewer approvals than the people it names', () => {
    expect(
      effectiveMinApprovals(rule({ minApprovals: 1, requiredApprovers: ['a', 'b', 'c'] })),
    ).toBe(3);
    expect(
      effectiveMinApprovals(rule({ minApprovals: 1, requiredApprovers: ['a'], anyOf: ['x', 'y'] })),
    ).toBe(2);
    expect(effectiveMinApprovals(rule({ minApprovals: 5 }))).toBe(5);
  });

  it('is a condition unless nothing is asked at all', () => {
    expect(ruleHasCondition(rule({ minApprovals: 0, requiredApprovers: [] }))).toBe(false);
    expect(ruleHasCondition(rule({ minApprovals: 0 }))).toBe(true); // one required person
    expect(ruleHasCondition(rule({ minApprovals: 1, requiredApprovers: [] }))).toBe(true);
  });
});

describe('repoMatchesPattern', () => {
  it('matches exactly, case-insensitively', () => {
    expect(repoMatchesPattern('Acme/Web', repo('acme', 'web'))).toBe(true);
    expect(repoMatchesPattern('acme/web', repo('acme', 'web-2'))).toBe(false);
  });

  it('supports * (not across the slash) and ?', () => {
    expect(repoMatchesPattern('acme/*', repo('acme', 'anything'))).toBe(true);
    expect(repoMatchesPattern('acme/*', repo('other', 'web'))).toBe(false);
    expect(repoMatchesPattern('*/web-*', repo('acme', 'web-api'))).toBe(true);
    expect(repoMatchesPattern('*', repo('acme', 'web'))).toBe(false); // would need to cross the slash
    expect(repoMatchesPattern('acme/w?b', repo('acme', 'web'))).toBe(true);
    expect(repoMatchesPattern('acme/w?b', repo('acme', 'weeb'))).toBe(false);
  });

  it('treats regex characters in names literally', () => {
    expect(repoMatchesPattern('acme/a.b', repo('acme', 'a.b'))).toBe(true);
    expect(repoMatchesPattern('acme/a.b', repo('acme', 'axb'))).toBe(false);
    expect(repoMatchesPattern('acme/(x)', repo('acme', '(x)'))).toBe(true);
  });
});

describe('mergeRuleFor', () => {
  const strict = { repo: 'acme/*', ...rule({ minApprovals: 3 }) };
  const lenient = { repo: 'acme/web', ...rule({ minApprovals: 1, requiredApprovers: [] }) };

  it('uses the global rule when no override matches', () => {
    expect(mergeRuleFor(policy({ overrides: [strict] }), repo('other', 'x'))).toEqual(rule());
  });

  it('lets the first matching override win, not the most specific', () => {
    const p = policy({ overrides: [strict, lenient] });
    expect(mergeRuleFor(p, repo('acme', 'web'))?.minApprovals).toBe(3);
    expect(
      mergeRuleFor(policy({ overrides: [lenient, strict] }), repo('acme', 'web'))?.minApprovals,
    ).toBe(1);
  });

  it('is undefined when disabled, or when the matching rule asks for nothing', () => {
    expect(mergeRuleFor(policy({ enabled: false }), repo('a', 'b'))).toBeUndefined();
    const off = { repo: 'acme/*', minApprovals: 0, requiredApprovers: [], anyOf: [] };
    expect(mergeRuleFor(policy({ overrides: [off] }), repo('acme', 'x'))).toBeUndefined();
    expect(mergeRuleFor(policy({ overrides: [off] }), repo('other', 'x'))).toBeDefined();
  });
});

describe('describeMergeRule', () => {
  it('says the rule in words', () => {
    expect(describeMergeRule(rule())).toBe('2 approvals incl. Rikai.Thoan');
    expect(describeMergeRule(rule({ minApprovals: 1, requiredApprovers: [] }))).toBe('1 approval');
    expect(describeMergeRule(rule({ minApprovals: 3, requiredApprovers: ['A', 'B'] }))).toBe(
      '3 approvals incl. A, B',
    );
    expect(describeMergeRule(rule({ anyOf: ['Ann', 'Bo'] }))).toBe(
      '2 approvals incl. Rikai.Thoan and one of Ann, Bo',
    );
  });

  it('shows the effective count when the named people imply more', () => {
    expect(describeMergeRule(rule({ minApprovals: 1, requiredApprovers: ['A', 'B'] }))).toBe(
      '2 approvals incl. A, B',
    );
  });
});
