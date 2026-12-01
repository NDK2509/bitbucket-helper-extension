import { describe, expect, it } from 'vitest';
import {
  classifyOpenState,
  existingTabNotice,
  isMentionablePath,
  promptFileStem,
  tabLabelMatches,
} from '../../../src/session/existingTab';
import type { ExistingTabOutcome } from '../../../src/session/existingTab';

const outcome = (over: Partial<ExistingTabOutcome> = {}): ExistingTabOutcome => ({
  how: 'likely-open',
  tabFocused: true,
  clipboardCopied: true,
  mention: 'requested',
  filePath: '/store/attached-comments/ws-repo-pr7-20261201T101500Z.md',
  paste: 'not-attempted',
  ...over,
});

describe('tabLabelMatches', () => {
  it('matches equal titles ignoring whitespace differences', () => {
    expect(tabLabelMatches('Fix the  login bug', 'Fix the login bug')).toBe(true);
    expect(tabLabelMatches(' Fix the login bug ', 'Fix the login bug')).toBe(true);
  });

  it('matches a label cut to 24 characters plus an ellipsis', () => {
    const title = 'Fix the flaky login test on slow CI runners';
    const label = `${title.slice(0, 24)}…`;
    expect(tabLabelMatches(label, title)).toBe(true);
    expect(tabLabelMatches(label, 'Fix the flaky logout test')).toBe(false);
  });

  it('never matches without a title, without a label, or for a different title', () => {
    expect(tabLabelMatches('Claude Code', undefined)).toBe(false);
    expect(tabLabelMatches('Claude Code', '')).toBe(false);
    expect(tabLabelMatches('', 'Fix it')).toBe(false);
    expect(tabLabelMatches('…', 'Fix it')).toBe(false);
    expect(tabLabelMatches('Other title', 'Fix it')).toBe(false);
  });
});

describe('classifyOpenState', () => {
  it('distinguishes a matching tab, other Claude tabs and none', () => {
    expect(classifyOpenState('Fix it', ['Other', 'Fix it'])).toBe('likely-open');
    expect(classifyOpenState('Fix it', ['Other'])).toBe('possibly-open');
    expect(classifyOpenState(undefined, ['Fix it'])).toBe('possibly-open');
    expect(classifyOpenState('Fix it', [])).toBe('not-open');
  });
});

describe('isMentionablePath', () => {
  it('rejects the paths Claude Code refuses to @-mention', () => {
    expect(isMentionablePath('/home/me/Antigravity IDE/User/x.md')).toBe(true);
    expect(isMentionablePath('/home/me/dir #1/x.md')).toBe(false);
    expect(isMentionablePath('/home/me/"q"/x.md')).toBe(false);
    expect(isMentionablePath('~/x.md')).toBe(false);
    expect(isMentionablePath('/a\nb.md')).toBe(false);
    expect(isMentionablePath('')).toBe(false);
  });
});

describe('promptFileStem', () => {
  it('turns a PR key into a safe file name stem', () => {
    expect(promptFileStem('my-ws/my.repo#12')).toBe('my-ws-my.repo-pr12');
    expect(promptFileStem('../../etc/passwd#1')).toBe('etc-passwd-pr1');
    expect(promptFileStem('a b\\c"d#9')).toBe('a-b-c-d-pr9');
    expect(promptFileStem('')).toBe('pr');
    expect(promptFileStem('x'.repeat(200))).toHaveLength(60);
  });
});

describe('existingTabNotice', () => {
  it('says what was requested and never claims the text is in the input', () => {
    const text = existingTabNotice(outcome());
    expect(text).toContain('already open');
    expect(text).toContain('focused it');
    expect(text).toContain(
      'asked Claude Code to add an @-mention of ws-repo-pr7-20261201T101500Z.md',
    );
    expect(text).toContain('copied the full prompt to the clipboard');
    expect(text).toContain(
      'Prompt copied — paste (Ctrl+V) into the Claude input if it is not shown.',
    );
    expect(text).toContain('Nothing was sent');
    expect(text).toContain('may ask permission');
    expect(text).not.toMatch(/in its input|is in the input|was added/);
  });

  it('explains the case where Claude Code dropped the prompt', () => {
    expect(existingTabNotice(outcome({ how: 'prompt-not-applied' }))).toContain(
      'does not apply a prompt',
    );
  });

  it('reports every failure honestly', () => {
    expect(
      existingTabNotice(outcome({ tabFocused: false, mention: 'tab-not-confirmed' })),
    ).toContain('could not confirm that its tab is in front, skipped the @-mention');
    expect(existingTabNotice(outcome({ mention: 'file-failed' }))).toContain(
      'could not write the comments file',
    );
    expect(existingTabNotice(outcome({ mention: 'failed' }))).toContain(
      'could not add the @-mention',
    );
    expect(existingTabNotice(outcome({ mention: 'unavailable' }))).toContain('is not available');
    const noClipboard = existingTabNotice(outcome({ clipboardCopied: false, mention: 'failed' }));
    expect(noClipboard).toContain('could not copy the prompt to the clipboard');
    expect(noClipboard).toContain('Copy Attached Comments Prompt');
    expect(noClipboard).not.toContain('Prompt copied');
  });

  it('describes paste and clipboard-only delivery without a file permission remark', () => {
    const paste = existingTabNotice(
      outcome({ mention: 'not-attempted', paste: 'requested', filePath: undefined }),
    );
    expect(paste).toContain('asked the editor to paste the prompt into its input');
    expect(paste).not.toContain('permission');
    const clipboard = existingTabNotice(
      outcome({ tabFocused: false, mention: 'not-attempted', paste: 'not-attempted' }),
    );
    expect(clipboard).toContain('copied the full prompt to the clipboard');
    expect(clipboard).not.toContain('@-mention');
  });
});
