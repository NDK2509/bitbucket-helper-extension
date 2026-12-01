import { describe, expect, it } from 'vitest';
import {
  approverChoices,
  DEFAULT_MIN_APPROVALS,
  parseApprovalCount,
  parseMergePolicy,
  parsePeople,
  selfRequiredIssues,
} from '../../../src/config/mergeRules';
import type { RawMergeSettings } from '../../../src/config/mergeRules';

const raw = (over: Partial<RawMergeSettings> = {}): RawMergeSettings => ({
  enabled: true,
  requiredOnlyWhenReviewer: false,
  requiredApprovers: ['Rikai.Thoan'],
  minApprovals: undefined,
  minOtherApprovals: undefined,
  rules: undefined,
  ...over,
});

describe('parsePeople', () => {
  it('trims, drops blanks and junk, and de-duplicates ignoring case', () => {
    expect(parsePeople([' Rikai.Thoan ', 'rikai.thoan', '', '  ', 5, null, 'bob'])).toEqual([
      'Rikai.Thoan',
      'bob',
    ]);
  });

  it('accepts a lone string and ignores anything else', () => {
    expect(parsePeople(' Ann ')).toEqual(['Ann']);
    expect(parsePeople(undefined)).toEqual([]);
    expect(parsePeople({ a: 1 })).toEqual([]);
  });
});

describe('parseApprovalCount', () => {
  it('accepts whole numbers in range without an issue', () => {
    expect(parseApprovalCount(3, 2, 's')).toEqual({ count: 3 });
    expect(parseApprovalCount(0, 2, 's')).toEqual({ count: 0 });
  });

  it('floors, clamps and falls back, saying so', () => {
    expect(parseApprovalCount(2.9, 2, 's')).toMatchObject({ count: 2 });
    expect(parseApprovalCount(-3, 2, 's')).toMatchObject({ count: 0 });
    expect(parseApprovalCount(500, 2, 's').count).toBe(20);
    expect(parseApprovalCount('2', 2, 's').count).toBe(2);
    expect(parseApprovalCount(Number.NaN, 4, 's').count).toBe(4);
    for (const bad of [2.9, -3, 500, '2', Number.NaN]) {
      expect(parseApprovalCount(bad, 2, 'some.setting').issue).toContain('some.setting');
    }
  });
});

describe('parseMergePolicy: global rule', () => {
  it('defaults to 2 approvals including Rikai.Thoan', () => {
    const { policy, issues } = parseMergePolicy(raw());
    expect(policy.rule).toEqual({
      minApprovals: DEFAULT_MIN_APPROVALS,
      requiredApprovers: ['Rikai.Thoan'],
      anyOf: [],
    });
    expect(DEFAULT_MIN_APPROVALS).toBe(2);
    expect(issues).toEqual([]);
  });

  it('reads minApprovals as the total and ignores the deprecated alias when both are set', () => {
    const { policy, issues } = parseMergePolicy(raw({ minApprovals: 3, minOtherApprovals: 5 }));
    expect(policy.rule.minApprovals).toBe(3);
    expect(issues).toEqual([]);
  });

  it('migrates minOtherApprovals to required.length + minOther, and says so', () => {
    const { policy, issues } = parseMergePolicy(
      raw({ minOtherApprovals: 1, requiredApprovers: ['Rikai.Thoan', 'Ann'] }),
    );
    expect(policy.rule.minApprovals).toBe(3);
    expect(issues).toHaveLength(1);
    expect(issues[0]).toContain('minOtherApprovals is deprecated');
    expect(issues[0]).toContain('3 approval(s) in total');
  });

  it('migrates the old default (1 other + Rikai) to the new default total of 2', () => {
    expect(parseMergePolicy(raw({ minOtherApprovals: 1 })).policy.rule.minApprovals).toBe(2);
  });

  it('migrates with the cleaned required list (blanks and duplicates do not inflate it)', () => {
    const { policy } = parseMergePolicy(
      raw({ minOtherApprovals: 1, requiredApprovers: ['A', 'a', ' ', 'B'] }),
    );
    expect(policy.rule.requiredApprovers).toEqual(['A', 'B']);
    expect(policy.rule.minApprovals).toBe(3);
  });

  it('clamps an out-of-range minApprovals and reports it', () => {
    const high = parseMergePolicy(raw({ minApprovals: 99 }));
    expect(high.policy.rule.minApprovals).toBe(20);
    expect(high.issues[0]).toContain('minApprovals');
    const bad = parseMergePolicy(raw({ minApprovals: 'two' }));
    expect(bad.policy.rule.minApprovals).toBe(2);
    expect(bad.issues[0]).toContain('must be a number');
  });

  it('flags a rule that asks for nothing instead of silently never going green', () => {
    const { issues } = parseMergePolicy(raw({ minApprovals: 0, requiredApprovers: [] }));
    expect(issues.join(' ')).toContain('asks for nothing');
    expect(
      parseMergePolicy(raw({ minApprovals: 0, requiredApprovers: [], enabled: false })).issues,
    ).toEqual([]);
  });

  it('flags a minApprovals below the number of required approvers', () => {
    const { issues } = parseMergePolicy(raw({ minApprovals: 1, requiredApprovers: ['A', 'B'] }));
    expect(issues.join(' ')).toContain('lower than the 2 required approvers');
  });

  it('carries the flags through', () => {
    const { policy } = parseMergePolicy(raw({ enabled: false, requiredOnlyWhenReviewer: true }));
    expect(policy).toMatchObject({ enabled: false, requiredOnlyWhenReviewer: true });
  });
});

describe('parseMergePolicy: per-repository rules', () => {
  const rules = (value: unknown, over: Partial<RawMergeSettings> = {}) =>
    parseMergePolicy(raw({ minApprovals: 2, rules: value, ...over }));

  it('parses entries in order and inherits omitted fields from the global rule', () => {
    const { policy, issues } = rules([
      { repo: 'acme/*', minApprovals: 3, requiredApprovers: ['Ann'], anyOf: ['Bo', 'Cy'] },
      { repo: 'x/y' },
    ]);
    expect(issues).toEqual([]);
    expect(policy.overrides).toEqual([
      { repo: 'acme/*', minApprovals: 3, requiredApprovers: ['Ann'], anyOf: ['Bo', 'Cy'] },
      { repo: 'x/y', minApprovals: 2, requiredApprovers: ['Rikai.Thoan'], anyOf: [] },
    ]);
  });

  it('lets an explicit empty requiredApprovers mean nobody in particular', () => {
    const { policy } = rules([{ repo: 'a/b', requiredApprovers: [], minApprovals: 1 }]);
    expect(policy.overrides[0]).toMatchObject({ requiredApprovers: [], minApprovals: 1 });
  });

  it('drops invalid entries and says which', () => {
    const { policy, issues } = rules([
      { minApprovals: 1 },
      'acme/web',
      { repo: 'no-slash' },
      { repo: 'a/b/c' },
      { repo: '   ' },
      { repo: 'ok/ok' },
    ]);
    expect(policy.overrides.map((o) => o.repo)).toEqual(['ok/ok']);
    expect(issues).toHaveLength(5);
    expect(issues[0]).toContain('rules[0]');
    expect(issues[4]).toContain('rules[4]');
  });

  it('clamps a bad per-repo count and ignores a non-list value', () => {
    const clamped = rules([{ repo: 'a/b', minApprovals: 50 }]);
    expect(clamped.policy.overrides[0]?.minApprovals).toBe(20);
    expect(clamped.issues[0]).toContain('rules[0].minApprovals');
    const notList = rules({ repo: 'a/b' });
    expect(notList.policy.overrides).toEqual([]);
    expect(notList.issues[0]).toContain('must be a list');
    expect(rules(undefined).issues).toEqual([]);
    expect(rules(null).policy.overrides).toEqual([]);
  });

  it('drops an anyOf that names a required person (it would be double-counted)', () => {
    const { policy } = rules([{ repo: 'a/b', requiredApprovers: ['Ann'], anyOf: ['ann', 'Bo'] }]);
    expect(policy.overrides[0]?.anyOf).toEqual([]);
  });
});

describe('selfRequiredIssues', () => {
  const me = { uuid: '{me}', displayName: 'Me Myself', nickname: 'me.myself' };

  it('warns when I am named as a required approver, globally or per repository', () => {
    const global = parseMergePolicy(raw({ requiredApprovers: ['ME.MYSELF'] })).policy;
    expect(selfRequiredIssues(global, me)[0]).toContain('cannot approve your own');
    const override = parseMergePolicy(
      raw({ rules: [{ repo: 'a/b', requiredApprovers: ['Me Myself'] }] }),
    ).policy;
    expect(selfRequiredIssues(override, me)).toHaveLength(1);
  });

  it('is silent otherwise, when disabled, or when I am unknown', () => {
    const policy = parseMergePolicy(raw()).policy;
    expect(selfRequiredIssues(policy, me)).toEqual([]);
    expect(selfRequiredIssues(policy, undefined)).toEqual([]);
    const off = parseMergePolicy(raw({ enabled: false, requiredApprovers: ['me.myself'] })).policy;
    expect(selfRequiredIssues(off, me)).toEqual([]);
  });
});

describe('approverChoices', () => {
  const known = [
    { displayName: 'Ann Lee', nickname: 'ann.lee', identifier: 'ann.lee' },
    { displayName: 'Bo', identifier: 'Bo' },
  ];

  it('lists seen people, ticking those currently required (matched by any name)', () => {
    expect(approverChoices(known, ['Ann Lee'])).toEqual([
      { label: 'Ann Lee', description: 'ann.lee', identifier: 'ann.lee', picked: true },
      { label: 'Bo', identifier: 'Bo', picked: false },
    ]);
  });

  it('keeps configured names nobody has been seen with, ticked', () => {
    const choices = approverChoices(known, ['bo', 'Rikai.Thoan']);
    expect(choices.map((c) => [c.label, c.picked])).toEqual([
      ['Ann Lee', false],
      ['Bo', true],
      ['Rikai.Thoan', true],
    ]);
    expect(choices[2]).toMatchObject({
      description: 'from your settings',
      identifier: 'Rikai.Thoan',
    });
  });

  it('works with nobody seen', () => {
    expect(approverChoices([], [])).toEqual([]);
  });
});
