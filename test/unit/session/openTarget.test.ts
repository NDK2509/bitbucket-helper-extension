import { describe, expect, it } from 'vitest';
import {
  CLAUDE_OPEN_COMMAND,
  extensionSeed,
  fallbackNotice,
  isOutsideWorkspace,
  openInClaudeExtension,
} from '../../../src/session/openTarget';
import type {
  ClaudeExtensionPort,
  ExtensionAvailability,
  OpenRequest,
} from '../../../src/session/openTarget';

const ID = '123E4567-E89B-42D3-A456-426614174000';
const READY: ExtensionAvailability = {
  installed: true,
  active: true,
  commandRegistered: true,
  mentionCommandRegistered: true,
  usesTerminal: false,
};
const TEXT = 'Fix it\n$(whoami) `id` ; rm -rf /';
const TITLE = 'Fix the login bug';
const FILE =
  '/home/me/.config/Code/User/globalStorage/x.local-dev.bb/attached-comments/ws-repo-pr7-20261201T101500Z.md';

interface Calls {
  opened: { sessionId: string | undefined; prompt: string | undefined }[];
  copied: string[];
  probes: number;
  files: { stem: string; text: string }[];
  mentions: string[];
  pastes: number;
  waits: { newTab: number[]; active: (string | undefined)[] };
}

interface Behaviour {
  /** Labels of the Claude Code tabs open before the call. */
  tabs?: string[];
  /** Whether a new tab appears after open (a session that was not open yet). */
  newTab?: boolean;
  /** Whether a Claude Code tab becomes the active editor. */
  tabActive?: boolean;
  failures?: {
    open?: Error;
    copy?: Error;
    write?: Error;
    mention?: Error;
    paste?: Error;
  };
  filePath?: string;
}

function fakePort(
  availability: ExtensionAvailability,
  behaviour: Behaviour = {},
): { port: ClaudeExtensionPort; calls: Calls } {
  const failures = behaviour.failures ?? {};
  const calls: Calls = {
    opened: [],
    copied: [],
    probes: 0,
    files: [],
    mentions: [],
    pastes: 0,
    waits: { newTab: [], active: [] },
  };
  const port: ClaudeExtensionPort = {
    probe: () => {
      calls.probes += 1;
      return Promise.resolve(availability);
    },
    open: (sessionId, prompt) => {
      if (failures.open) {
        return Promise.reject(failures.open);
      }
      calls.opened.push({ sessionId, prompt });
      return Promise.resolve();
    },
    copyToClipboard: (text) => {
      if (failures.copy) {
        return Promise.reject(failures.copy);
      }
      calls.copied.push(text);
      return Promise.resolve();
    },
    claudeTabLabels: () => behaviour.tabs ?? [],
    waitForNewClaudeTab: (previousCount) => {
      calls.waits.newTab.push(previousCount);
      return Promise.resolve(behaviour.newTab ?? false);
    },
    waitForActiveClaudeTab: (title) => {
      calls.waits.active.push(title);
      return Promise.resolve(behaviour.tabActive ?? true);
    },
    writePromptFile: (stem, text) => {
      if (failures.write) {
        return Promise.reject(failures.write);
      }
      calls.files.push({ stem, text });
      return Promise.resolve(behaviour.filePath ?? FILE);
    },
    mentionFile: (filePath) => {
      if (failures.mention) {
        return Promise.reject(failures.mention);
      }
      calls.mentions.push(filePath);
      return Promise.resolve();
    },
    pasteIntoActiveChat: () => {
      if (failures.paste) {
        return Promise.reject(failures.paste);
      }
      calls.pastes += 1;
      return Promise.resolve();
    },
  };
  return { port, calls };
}

const request = (over: Partial<OpenRequest> = {}): OpenRequest => ({
  mode: 'auto',
  sessionId: ID,
  linkedCwd: '/work/app',
  workspaceFolders: ['/work/app'],
  seedMode: 'terminalText',
  promptText: TEXT,
  sessionTitle: TITLE,
  existingTabDelivery: 'mention',
  promptFileStem: 'ws-repo-pr7',
  ...over,
});

describe('openInClaudeExtension', () => {
  it('opens a tab with the normalized session id and the prompt, in auto and extension mode', async () => {
    for (const mode of ['auto', 'extension'] as const) {
      const { port, calls } = fakePort(READY, { newTab: true });
      const result = await openInClaudeExtension(request({ mode }), port);
      expect(result).toEqual({
        via: 'extension',
        promptSeeded: true,
        promptCopied: false,
        cwdOutsideWorkspace: false,
      });
      expect(calls.opened).toEqual([{ sessionId: ID.toLowerCase(), prompt: TEXT }]);
      // Nothing beyond the open call when Claude Code applied the prompt itself.
      expect(calls.copied).toEqual([]);
      expect(calls.files).toEqual([]);
      expect(calls.mentions).toEqual([]);
      expect(calls.pastes).toBe(0);
    }
  });

  it('never probes or calls the extension in terminal mode', async () => {
    const { port, calls } = fakePort(READY);
    expect(await openInClaudeExtension(request({ mode: 'terminal' }), port)).toEqual({
      via: 'terminal',
      reason: 'setting-terminal',
    });
    expect(calls.probes).toBe(0);
    expect(calls.opened).toEqual([]);
  });

  it.each([
    [
      'not installed',
      { ...READY, installed: false, active: false, commandRegistered: false },
      'not-installed',
    ],
    ['inactive', { ...READY, active: false, commandRegistered: false }, 'not-active'],
    ['command missing', { ...READY, commandRegistered: false }, 'command-missing'],
  ] as const)(
    'falls back to the terminal when the extension is %s',
    async (_name, availability, reason) => {
      for (const mode of ['auto', 'extension'] as const) {
        const { port, calls } = fakePort(availability);
        expect(await openInClaudeExtension(request({ mode }), port)).toEqual({
          via: 'terminal',
          reason,
        });
        expect(calls.opened).toEqual([]);
      }
    },
  );

  it('falls back to the terminal when the command rejects, keeping the error for the log', async () => {
    const { port, calls } = fakePort(READY, { failures: { open: new Error('boom') } });
    expect(await openInClaudeExtension(request(), port)).toEqual({
      via: 'terminal',
      reason: 'open-failed',
      error: 'boom',
    });
    expect(calls.copied).toEqual([]);
  });

  it('uses the terminal to continue the latest session or for an invalid id, in every mode', async () => {
    for (const mode of ['auto', 'extension'] as const) {
      const { port, calls } = fakePort(READY);
      expect(await openInClaudeExtension(request({ mode, sessionId: undefined }), port)).toEqual({
        via: 'terminal',
        reason: 'no-session',
      });
      expect(
        await openInClaudeExtension(request({ mode, sessionId: 'not-a-uuid; rm -rf /' }), port),
      ).toEqual({ via: 'terminal', reason: 'invalid-session-id' });
      expect(calls.opened).toEqual([]);
    }
  });

  it('auto mode respects the extension terminal mode, extension mode overrides it', async () => {
    const terminalMode = { ...READY, usesTerminal: true };
    const auto = fakePort(terminalMode);
    expect(await openInClaudeExtension(request(), auto.port)).toEqual({
      via: 'terminal',
      reason: 'extension-uses-terminal',
    });
    const forced = fakePort(terminalMode, { newTab: true });
    expect((await openInClaudeExtension(request({ mode: 'extension' }), forced.port)).via).toBe(
      'extension',
    );
  });

  it('auto mode uses the terminal when the linked folder is outside the workspace; extension mode opens and flags it', async () => {
    const outside = { linkedCwd: '/other/project' };
    const auto = fakePort(READY);
    expect(await openInClaudeExtension(request(outside), auto.port)).toEqual({
      via: 'terminal',
      reason: 'cwd-outside-workspace',
    });
    expect(auto.calls.opened).toEqual([]);

    const forced = fakePort(READY, { newTab: true });
    expect(
      await openInClaudeExtension(request({ ...outside, mode: 'extension' }), forced.port),
    ).toMatchObject({ via: 'extension', cwdOutsideWorkspace: true });
    expect(forced.calls.opened).toHaveLength(1);
  });

  it('opens without a prompt when there is nothing to seed or seedMode is none, without any delivery attempt', async () => {
    for (const over of [{ promptText: undefined }, { seedMode: 'none' as const }]) {
      const { port, calls } = fakePort(READY, { tabs: [TITLE] });
      const result = await openInClaudeExtension(request(over), port);
      expect(result).toMatchObject({ via: 'extension', promptSeeded: false, promptCopied: false });
      expect(result).not.toHaveProperty('existingTab');
      expect(calls.opened[0]?.prompt).toBeUndefined();
      expect(calls.copied).toEqual([]);
      expect(calls.files).toEqual([]);
      expect(calls.mentions).toEqual([]);
    }
  });

  it('clipboard seed mode opens without a prompt and copies the text after the tab opened', async () => {
    const { port, calls } = fakePort(READY);
    const result = await openInClaudeExtension(request({ seedMode: 'clipboard' }), port);
    expect(result).toMatchObject({ via: 'extension', promptSeeded: false, promptCopied: true });
    expect(result).not.toHaveProperty('existingTab');
    expect(calls.opened[0]?.prompt).toBeUndefined();
    expect(calls.copied).toEqual([TEXT]);
  });

  it('keeps the open result when the clipboard copy fails', async () => {
    const { port } = fakePort(READY, { failures: { copy: new Error('no clipboard') } });
    expect(await openInClaudeExtension(request({ seedMode: 'clipboard' }), port)).toMatchObject({
      via: 'extension',
      promptCopied: false,
    });
  });
});

describe('openInClaudeExtension with a session that is already open', () => {
  it('a matching tab label: focuses without offering the prompt, then mentions a file and copies', async () => {
    const { port, calls } = fakePort(READY, { tabs: ['Other', TITLE] });
    const result = await openInClaudeExtension(request(), port);

    expect(calls.opened).toEqual([{ sessionId: ID.toLowerCase(), prompt: undefined }]);
    expect(calls.waits.newTab).toEqual([]);
    expect(calls.copied).toEqual([TEXT]);
    expect(calls.files).toEqual([{ stem: 'ws-repo-pr7', text: TEXT }]);
    expect(calls.mentions).toEqual([FILE]);
    expect(calls.pastes).toBe(0);
    expect(result).toEqual({
      via: 'extension',
      promptSeeded: false,
      promptCopied: true,
      cwdOutsideWorkspace: false,
      existingTab: {
        how: 'likely-open',
        tabFocused: true,
        clipboardCopied: true,
        mention: 'requested',
        filePath: FILE,
        paste: 'not-attempted',
      },
    });
  });

  it('a truncated tab label (24 characters and an ellipsis) still matches a long title', async () => {
    const title = 'Fix the flaky login test on slow CI runners';
    const { port, calls } = fakePort(READY, { tabs: ['Fix the flaky login tes\u2026'] });
    await openInClaudeExtension(request({ sessionTitle: title }), port);
    expect(calls.opened[0]?.prompt).toBeUndefined();
    expect(calls.mentions).toHaveLength(1);
  });

  it('no matching label but other Claude tabs: offers the prompt, sees no new tab, then falls back', async () => {
    const { port, calls } = fakePort(READY, { tabs: ['Unrelated'], newTab: false });
    const result = await openInClaudeExtension(request(), port);

    expect(calls.opened).toEqual([{ sessionId: ID.toLowerCase(), prompt: TEXT }]);
    expect(calls.waits.newTab).toEqual([1]);
    expect(calls.mentions).toEqual([FILE]);
    expect(result).toMatchObject({
      promptSeeded: false,
      promptCopied: true,
      existingTab: { how: 'prompt-not-applied', mention: 'requested' },
    });
  });

  it('no tab at all and no new tab (session shown in the side bar): same fallback', async () => {
    const { port, calls } = fakePort(READY, { tabs: [], newTab: false });
    const result = await openInClaudeExtension(request(), port);
    expect(calls.opened[0]?.prompt).toBe(TEXT);
    expect(calls.waits.newTab).toEqual([0]);
    expect(result).toMatchObject({ existingTab: { how: 'prompt-not-applied' } });
  });

  it('an unknown session title (description marker link) is treated as possibly open and verified by tab count', async () => {
    const { port, calls } = fakePort(READY, { tabs: [TITLE], newTab: true });
    const result = await openInClaudeExtension(request({ sessionTitle: undefined }), port);
    expect(calls.opened[0]?.prompt).toBe(TEXT);
    expect(result).toMatchObject({ promptSeeded: true });
    expect(result).not.toHaveProperty('existingTab');
    expect(calls.mentions).toEqual([]);
  });

  it('paste delivery copies, waits for the tab, pastes once, and writes no file', async () => {
    const { port, calls } = fakePort(READY, { tabs: [TITLE] });
    const result = await openInClaudeExtension(request({ existingTabDelivery: 'paste' }), port);
    expect(calls.copied).toEqual([TEXT]);
    expect(calls.waits.active).toEqual([TITLE]);
    expect(calls.pastes).toBe(1);
    expect(calls.files).toEqual([]);
    expect(calls.mentions).toEqual([]);
    expect(result).toMatchObject({
      existingTab: { paste: 'requested', mention: 'not-attempted', clipboardCopied: true },
    });
  });

  it('clipboard delivery only copies: no tab wait, no file, no mention, no paste', async () => {
    const { port, calls } = fakePort(READY, { tabs: [TITLE] });
    const result = await openInClaudeExtension(request({ existingTabDelivery: 'clipboard' }), port);
    expect(calls.copied).toEqual([TEXT]);
    expect(calls.waits.active).toEqual([]);
    expect(calls.files).toEqual([]);
    expect(calls.mentions).toEqual([]);
    expect(calls.pastes).toBe(0);
    expect(result).toMatchObject({
      existingTab: { tabFocused: false, mention: 'not-attempted', paste: 'not-attempted' },
    });
  });

  it('does not mention or paste into a tab that was not confirmed in front, but still copies', async () => {
    for (const existingTabDelivery of ['mention', 'paste'] as const) {
      const { port, calls } = fakePort(READY, { tabs: [TITLE], tabActive: false });
      const result = await openInClaudeExtension(request({ existingTabDelivery }), port);
      expect(calls.mentions).toEqual([]);
      expect(calls.pastes).toBe(0);
      expect(calls.copied).toEqual([TEXT]);
      expect(result).toMatchObject({
        promptCopied: true,
        existingTab: {
          tabFocused: false,
          mention: existingTabDelivery === 'mention' ? 'tab-not-confirmed' : 'not-attempted',
          paste: existingTabDelivery === 'paste' ? 'tab-not-confirmed' : 'not-attempted',
        },
      });
    }
  });

  it.each([
    [
      'the mention command is missing',
      { ...READY, mentionCommandRegistered: false },
      {},
      'unavailable',
    ],
    [
      'writing the file fails',
      READY,
      { failures: { write: new Error('disk full') } },
      'file-failed',
    ],
    ['the mention command rejects', READY, { failures: { mention: new Error('x') } }, 'failed'],
    [
      'the path has a character Claude Code rejects',
      READY,
      { filePath: '/home/me/dir #1/x.md' },
      'unmentionable-path',
    ],
  ] as const)(
    'keeps the clipboard copy when %s',
    async (_name, availability, behaviour, mention) => {
      const { port, calls } = fakePort(availability, { tabs: [TITLE], ...behaviour });
      const result = await openInClaudeExtension(request(), port);
      expect(calls.copied).toEqual([TEXT]);
      expect(result).toMatchObject({
        via: 'extension',
        promptCopied: true,
        existingTab: { mention, clipboardCopied: true },
      });
      expect(calls.mentions).toEqual([]);
    },
  );

  it('a failing paste or clipboard is reported, never thrown', async () => {
    const pasteFails = fakePort(READY, { tabs: [TITLE], failures: { paste: new Error('x') } });
    expect(
      await openInClaudeExtension(request({ existingTabDelivery: 'paste' }), pasteFails.port),
    ).toMatchObject({ existingTab: { paste: 'failed', clipboardCopied: true } });

    const noClipboard = fakePort(READY, { tabs: [TITLE], failures: { copy: new Error('x') } });
    const clipboardResult = await openInClaudeExtension(
      request({ existingTabDelivery: 'paste' }),
      noClipboard.port,
    );
    expect(clipboardResult).toMatchObject({
      promptCopied: false,
      existingTab: { paste: 'no-clipboard', clipboardCopied: false },
    });
    expect(noClipboard.calls.pastes).toBe(0);

    // The mention path does not depend on the clipboard.
    const mentionOnly = fakePort(READY, { tabs: [TITLE], failures: { copy: new Error('x') } });
    expect(await openInClaudeExtension(request(), mentionOnly.port)).toMatchObject({
      promptCopied: false,
      existingTab: { mention: 'requested', clipboardCopied: false },
    });
  });

  it('never submits anything: the port has no submit operation and the prompt only goes to open when the session is not open', async () => {
    const { port, calls } = fakePort(READY, { tabs: [TITLE] });
    await openInClaudeExtension(request(), port);
    expect(Object.keys(port).filter((name) => /send|submit|enter/i.test(name))).toEqual([]);
    expect(calls.opened.every((call) => call.prompt === undefined)).toBe(true);
  });

  it('keeps the same behaviour in extension mode', async () => {
    const { port, calls } = fakePort(READY, { tabs: [TITLE] });
    await openInClaudeExtension(request({ mode: 'extension' }), port);
    expect(calls.mentions).toEqual([FILE]);
  });
});

describe('extensionSeed', () => {
  it('maps seed modes to input text, clipboard or nothing', () => {
    expect(extensionSeed('terminalText', TEXT)).toEqual({ prompt: TEXT });
    expect(extensionSeed('argument', TEXT)).toEqual({ prompt: TEXT });
    expect(extensionSeed('clipboard', TEXT)).toEqual({ clipboard: TEXT });
    expect(extensionSeed('none', TEXT)).toEqual({});
    expect(extensionSeed('terminalText', undefined)).toEqual({});
    expect(extensionSeed('terminalText', '')).toEqual({});
  });
});

describe('isOutsideWorkspace', () => {
  it('is false for unknown cwd, the folder itself and subfolders, true for siblings and parents', () => {
    const folders = ['/work/app'];
    expect(isOutsideWorkspace(undefined, folders)).toBe(false);
    expect(isOutsideWorkspace('/work/app', folders)).toBe(false);
    expect(isOutsideWorkspace('/work/app/.claude/worktrees/x', folders)).toBe(false);
    expect(isOutsideWorkspace('/work/app-2', folders)).toBe(true);
    expect(isOutsideWorkspace('/work', folders)).toBe(true);
    expect(isOutsideWorkspace('/work/app', [])).toBe(true);
  });
});

describe('fallbackNotice', () => {
  it('stays quiet for expected fallbacks and explains the others', () => {
    expect(fallbackNotice('setting-terminal', 'terminal')).toBeUndefined();
    expect(fallbackNotice('no-session', 'auto')).toBeUndefined();
    expect(fallbackNotice('not-installed', 'auto')).toBeUndefined();
    expect(fallbackNotice('extension-uses-terminal', 'auto')).toBeUndefined();
    expect(fallbackNotice('not-installed', 'extension')?.warn).toBe(true);
    expect(fallbackNotice('open-failed', 'auto')?.warn).toBe(true);
    expect(fallbackNotice('command-missing', 'auto')?.text).toContain(CLAUDE_OPEN_COMMAND);
    expect(fallbackNotice('cwd-outside-workspace', 'auto')?.warn).toBe(false);
  });
});
