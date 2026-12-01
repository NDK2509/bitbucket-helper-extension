import { describe, expect, it } from 'vitest';
import { PASTE_END, PASTE_START, buildLaunchPlan } from '../../../src/session/launchPlan';
import type { LaunchPlanInput } from '../../../src/session/launchPlan';

const ID = '123e4567-e89b-42d3-a456-426614174000';
const link = { sessionId: ID, linkedAt: 't', source: 'manual' as const };
const TEXT = 'Fix it\nsecond line $(whoami) `id` ; rm -rf /';

const input = (over: Partial<LaunchPlanInput> = {}): LaunchPlanInput => ({
  command: 'claude',
  link,
  cwd: '/work/app',
  seedMode: 'terminalText',
  promptText: TEXT,
  ...over,
});

describe('buildLaunchPlan', () => {
  it('resumes the linked session in the given directory', () => {
    const plan = buildLaunchPlan(input({ seedMode: 'none' }));
    expect(plan).toEqual({ command: 'claude', args: ['--resume', ID], cwd: '/work/app' });
  });

  it('falls back to --continue without a link', () => {
    expect(buildLaunchPlan(input({ link: undefined, seedMode: 'none' })).args).toEqual([
      '--continue',
    ]);
  });

  it('terminalText mode wraps text in a bracketed paste and never adds a newline or arguments', () => {
    const plan = buildLaunchPlan(input());
    expect(plan.args).toEqual(['--resume', ID]);
    expect(plan.terminalInput).toBe(`${PASTE_START}${TEXT}${PASTE_END}`);
    expect(plan.terminalInput?.endsWith('\n')).toBe(false);
    expect(plan.terminalInput?.endsWith('\r')).toBe(false);
  });

  it('argument mode passes the text as one argv element, not through a shell', () => {
    const plan = buildLaunchPlan(input({ seedMode: 'argument' }));
    expect(plan.args).toEqual(['--resume', ID, TEXT]);
    expect(plan.terminalInput).toBeUndefined();
  });

  it('clipboard mode only resumes and exposes the text for the clipboard', () => {
    const plan = buildLaunchPlan(input({ seedMode: 'clipboard' }));
    expect(plan.args).toEqual(['--resume', ID]);
    expect(plan.clipboardText).toBe(TEXT);
  });

  it('adds no seed when there is no prompt text', () => {
    const plan = buildLaunchPlan(input({ promptText: undefined }));
    expect(plan.terminalInput).toBeUndefined();
    expect(plan.clipboardText).toBeUndefined();
  });

  it('never includes permission-bypass flags', () => {
    for (const seedMode of ['terminalText', 'argument', 'clipboard', 'none'] as const) {
      for (const l of [link, undefined]) {
        const plan = buildLaunchPlan(input({ seedMode, link: l }));
        expect([plan.command, ...plan.args.slice(0, 2)].join(' ')).not.toMatch(
          /dangerously|bypass|skip-permissions/,
        );
      }
    }
  });
});
