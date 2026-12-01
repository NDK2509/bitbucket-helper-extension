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
  usesTerminal: false,
};
const TEXT = 'Fix it\n$(whoami) `id` ; rm -rf /';

interface Calls {
  opened: { sessionId: string; prompt: string | undefined }[];
  copied: string[];
  probes: number;
}

function fakePort(
  availability: ExtensionAvailability,
  failures: { open?: Error; copy?: Error } = {},
): { port: ClaudeExtensionPort; calls: Calls } {
  const calls: Calls = { opened: [], copied: [], probes: 0 };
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
  ...over,
});

describe('openInClaudeExtension', () => {
  it('opens a tab with the normalized session id and the prompt, in auto and extension mode', async () => {
    for (const mode of ['auto', 'extension'] as const) {
      const { port, calls } = fakePort(READY);
      const result = await openInClaudeExtension(request({ mode }), port);
      expect(result).toEqual({
        via: 'extension',
        promptSeeded: true,
        promptCopied: false,
        cwdOutsideWorkspace: false,
      });
      expect(calls.opened).toEqual([{ sessionId: ID.toLowerCase(), prompt: TEXT }]);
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
    const { port, calls } = fakePort(READY, { open: new Error('boom') });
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
    const forced = fakePort(terminalMode);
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

    const forced = fakePort(READY);
    expect(
      await openInClaudeExtension(request({ ...outside, mode: 'extension' }), forced.port),
    ).toMatchObject({ via: 'extension', cwdOutsideWorkspace: true });
    expect(forced.calls.opened).toHaveLength(1);
  });

  it('opens without a prompt when there is nothing to seed or seedMode is none', async () => {
    for (const over of [{ promptText: undefined }, { seedMode: 'none' as const }]) {
      const { port, calls } = fakePort(READY);
      const result = await openInClaudeExtension(request(over), port);
      expect(result).toMatchObject({ via: 'extension', promptSeeded: false, promptCopied: false });
      expect(calls.opened[0]?.prompt).toBeUndefined();
      expect(calls.copied).toEqual([]);
    }
  });

  it('clipboard seed mode opens without a prompt and copies the text after the tab opened', async () => {
    const { port, calls } = fakePort(READY);
    const result = await openInClaudeExtension(request({ seedMode: 'clipboard' }), port);
    expect(result).toMatchObject({ via: 'extension', promptSeeded: false, promptCopied: true });
    expect(calls.opened[0]?.prompt).toBeUndefined();
    expect(calls.copied).toEqual([TEXT]);
  });

  it('keeps the open result when the clipboard copy fails', async () => {
    const { port } = fakePort(READY, { copy: new Error('no clipboard') });
    expect(await openInClaudeExtension(request({ seedMode: 'clipboard' }), port)).toMatchObject({
      via: 'extension',
      promptCopied: false,
    });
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
