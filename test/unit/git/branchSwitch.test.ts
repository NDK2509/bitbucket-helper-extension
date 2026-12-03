import { describe, expect, it } from 'vitest';
import {
  assessBranch,
  describeCommands,
  describeCurrentBranch,
  isSafeBranchName,
  isSafeRemoteName,
  planBranchSwitch,
  whyNoSwitch,
} from '../../../src/git/branchSwitch';

describe('isSafeBranchName', () => {
  it.each(['main', 'feature/retry-logic', 'release/1.2.x', 'user@work/fix_1', 'a+b'])(
    'accepts %s',
    (name) => expect(isSafeBranchName(name)).toBe(true),
  );

  it.each([
    '',
    '-D',
    '--upload-pack=evil',
    'a b',
    'a;b',
    '$(id)',
    'a`id`',
    'a..b',
    'a//b',
    'a/',
    'a.',
    'a.lock',
    'x/.hidden',
    'a@{1}',
    'a\nb',
    '.hidden',
    'x'.repeat(201),
  ])('rejects %j', (name) => expect(isSafeBranchName(name)).toBe(false));
});

describe('isSafeRemoteName', () => {
  it('accepts ordinary names and rejects option-like or odd ones', () => {
    expect(isSafeRemoteName('origin')).toBe(true);
    expect(isSafeRemoteName('my-fork.2')).toBe(true);
    for (const bad of ['', '-x', 'a b', 'a/b', 'a;b']) {
      expect(isSafeRemoteName(bad)).toBe(false);
    }
  });
});

describe('assessBranch', () => {
  it('matches only on the exact branch; detached HEAD differs; unknown stays unknown', () => {
    expect(assessBranch({ kind: 'branch', name: 'feature/x' }, 'feature/x')).toBe('matches');
    expect(assessBranch({ kind: 'branch', name: 'main' }, 'feature/x')).toBe('differs');
    expect(assessBranch({ kind: 'branch', name: 'Feature/x' }, 'feature/x')).toBe('differs');
    expect(assessBranch({ kind: 'detached' }, 'feature/x')).toBe('differs');
    expect(assessBranch({ kind: 'unknown' }, 'feature/x')).toBe('unknown');
  });
});

describe('planBranchSwitch', () => {
  const facts = { sourceBranch: 'feature/x', remote: 'origin', localExists: false, clean: true };

  it('fetches then creates a tracking branch when there is no local branch', () => {
    expect(planBranchSwitch(facts)).toEqual({
      offer: true,
      commands: [
        ['fetch', 'origin', 'feature/x'],
        ['checkout', '-b', 'feature/x', '--track', 'origin/feature/x'],
      ],
    });
  });

  it('fetches then checks out an existing local branch as it is', () => {
    expect(planBranchSwitch({ ...facts, localExists: true })).toEqual({
      offer: true,
      commands: [
        ['fetch', 'origin', 'feature/x'],
        ['checkout', 'feature/x', '--'],
      ],
    });
  });

  it('never contains a force, reset, stash or clean argument', () => {
    for (const localExists of [true, false]) {
      const plan = planBranchSwitch({ ...facts, localExists });
      const flat = plan.offer ? plan.commands.flat() : [];
      for (const forbidden of ['-f', '--force', '-B', 'reset', 'stash', 'clean', '--hard']) {
        expect(flat).not.toContain(forbidden);
      }
      expect(
        plan.offer && plan.commands.every((c) => ['fetch', 'checkout'].includes(c[0] ?? '')),
      ).toBe(true);
    }
  });

  it.each([
    [{ clean: false }, 'dirty'],
    [{ clean: undefined }, 'unknown-state'],
    [{ remote: undefined }, 'no-remote'],
    [{ remote: '-evil' }, 'unsafe-remote-name'],
    [{ sourceBranch: '--upload-pack=x' }, 'unsafe-branch-name'],
    [{ sourceBranch: 'a b' }, 'unsafe-branch-name'],
  ] as const)('offers nothing for %j', (override, reason) => {
    expect(planBranchSwitch({ ...facts, ...override })).toEqual({ offer: false, reason });
    expect(whyNoSwitch(reason)).not.toBe('');
  });

  it('describes the commands as they would be typed', () => {
    expect(
      describeCommands([
        ['fetch', 'origin', 'x'],
        ['checkout', 'x', '--'],
      ]),
    ).toBe('git fetch origin x\ngit checkout x --');
    expect(describeCurrentBranch({ kind: 'branch', name: 'main' })).toBe('"main"');
    expect(describeCurrentBranch({ kind: 'detached' })).toBe('a detached HEAD');
  });
});
