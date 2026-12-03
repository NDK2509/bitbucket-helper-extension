import { describe, expect, it } from 'vitest';
import type { ClaudeExtensionPort, ExtensionAvailability } from '../../../src/session/openTarget';
import {
  extensionFolder,
  newSessionFallbackNotice,
  newSessionTerminalReason,
  startNewSessionInExtension,
} from '../../../src/session/newSessionTarget';
import type { NewSessionRequest } from '../../../src/session/newSessionTarget';

const READY: ExtensionAvailability = {
  installed: true,
  active: true,
  commandRegistered: true,
  mentionCommandRegistered: true,
  usesTerminal: false,
};
const TEXT = 'Context\n$(whoami) `id` ; rm -rf /';

interface Behaviour {
  tabs?: string[];
  newTab?: boolean;
  openError?: Error;
  copyError?: Error;
}

function fakePort(availability: ExtensionAvailability, behaviour: Behaviour = {}) {
  const calls = {
    probes: 0,
    opened: [] as { sessionId: string | undefined; prompt: string | undefined }[],
    copied: [] as string[],
    waits: [] as number[],
  };
  const unused = (): never => {
    throw new Error('not used for a new session');
  };
  const port: ClaudeExtensionPort = {
    probe: () => {
      calls.probes += 1;
      return Promise.resolve(availability);
    },
    open: (sessionId, prompt) => {
      if (behaviour.openError) {
        return Promise.reject(behaviour.openError);
      }
      calls.opened.push({ sessionId, prompt });
      return Promise.resolve();
    },
    copyToClipboard: (text) => {
      if (behaviour.copyError) {
        return Promise.reject(behaviour.copyError);
      }
      calls.copied.push(text);
      return Promise.resolve();
    },
    claudeTabLabels: () => behaviour.tabs ?? ['one'],
    waitForNewClaudeTab: (previous) => {
      calls.waits.push(previous);
      return Promise.resolve(behaviour.newTab ?? true);
    },
    waitForActiveClaudeTab: unused,
    writePromptFile: unused,
    mentionFile: unused,
    pasteIntoActiveChat: unused,
  };
  return { port, calls };
}

const request = (over: Partial<NewSessionRequest> = {}): NewSessionRequest => ({
  mode: 'auto',
  cwd: '/work/app',
  workspaceFolders: ['/work/app', '/work/other'],
  seedMode: 'terminalText',
  promptText: TEXT,
  ...over,
});

describe('newSessionTerminalReason (decision matrix)', () => {
  const base = { cwd: '/work/app', workspaceFolders: ['/work/app'] };

  it.each([
    // mode, availability overrides, cwd/folders overrides, expected
    ['terminal', {}, {}, 'setting-terminal'],
    ['auto', {}, {}, undefined],
    ['extension', {}, {}, undefined],
    ['auto', { installed: false, active: false, commandRegistered: false }, {}, 'not-installed'],
    [
      'extension',
      { installed: false, active: false, commandRegistered: false },
      {},
      'not-installed',
    ],
    ['auto', { active: false, commandRegistered: false }, {}, 'not-active'],
    ['auto', { commandRegistered: false }, {}, 'command-missing'],
    ['extension', { commandRegistered: false }, {}, 'command-missing'],
    ['auto', { usesTerminal: true }, {}, 'extension-uses-terminal'],
    ['extension', { usesTerminal: true }, {}, undefined],
    ['auto', {}, { cwd: '/work/other' }, 'folder-not-primary'],
    ['extension', {}, { cwd: '/work/other' }, undefined],
    ['auto', {}, { cwd: '/elsewhere/app', workspaceFolders: [] }, 'folder-not-primary'],
    ['auto', {}, { cwd: '/work/app/', workspaceFolders: ['/work/app'] }, undefined],
  ] as const)('mode %s, availability %j, %j -> %s', (mode, availability, where, expected) => {
    expect(
      newSessionTerminalReason({ mode, ...base, ...where }, { ...READY, ...availability }),
    ).toBe(expected);
  });

  it('takes the first workspace folder as the folder the extension starts in', () => {
    expect(extensionFolder(['/a', '/b'])).toBe('/a');
    expect(extensionFolder([])).toBeUndefined();
  });
});

describe('startNewSessionInExtension', () => {
  it('opens a new session (no id) with the prompt and confirms it through the new tab', async () => {
    const { port, calls } = fakePort(READY);
    expect(await startNewSessionInExtension(request(), port)).toEqual({
      via: 'extension',
      promptSeeded: true,
      promptCopied: false,
      folderMismatch: false,
    });
    expect(calls.opened).toEqual([{ sessionId: undefined, prompt: TEXT }]);
    expect(calls.waits).toEqual([1]); // one Claude tab was open before
    expect(calls.copied).toEqual([]);
  });

  it('never touches the extension in terminal mode', async () => {
    const { port, calls } = fakePort(READY);
    expect(await startNewSessionInExtension(request({ mode: 'terminal' }), port)).toEqual({
      via: 'terminal',
      reason: 'setting-terminal',
    });
    expect(calls.probes).toBe(0);
    expect(calls.opened).toEqual([]);
  });

  it('hands over to the terminal when the extension is unusable, without opening anything', async () => {
    const { port, calls } = fakePort({ ...READY, commandRegistered: false });
    expect(await startNewSessionInExtension(request(), port)).toEqual({
      via: 'terminal',
      reason: 'command-missing',
    });
    expect(calls.opened).toEqual([]);
  });

  it('uses the terminal in auto mode when the PR folder is not the extension folder, and the extension with a mismatch flag in extension mode', async () => {
    const auto = fakePort(READY);
    expect(await startNewSessionInExtension(request({ cwd: '/work/other' }), auto.port)).toEqual({
      via: 'terminal',
      reason: 'folder-not-primary',
    });
    const forced = fakePort(READY);
    expect(
      await startNewSessionInExtension(
        request({ mode: 'extension', cwd: '/work/other' }),
        forced.port,
      ),
    ).toMatchObject({ via: 'extension', folderMismatch: true });
  });

  it('falls back to the terminal with the error text when the open command fails', async () => {
    const { port } = fakePort(READY, { openError: new Error('boom') });
    expect(await startNewSessionInExtension(request(), port)).toEqual({
      via: 'terminal',
      reason: 'open-failed',
      error: 'boom',
    });
  });

  it('copies the prompt to the clipboard when no new tab shows up', async () => {
    const { port, calls } = fakePort(READY, { newTab: false });
    expect(await startNewSessionInExtension(request(), port)).toMatchObject({
      via: 'extension',
      promptSeeded: false,
      promptCopied: true,
    });
    expect(calls.copied).toEqual([TEXT]);
  });

  it('clipboard seed mode opens a bare tab and copies the text, without offering it as a prompt', async () => {
    const { port, calls } = fakePort(READY);
    expect(
      await startNewSessionInExtension(request({ seedMode: 'clipboard' }), port),
    ).toMatchObject({
      via: 'extension',
      promptSeeded: false,
      promptCopied: true,
    });
    expect(calls.opened).toEqual([{ sessionId: undefined, prompt: undefined }]);
    expect(calls.copied).toEqual([TEXT]);
  });

  it('survives a failing clipboard write', async () => {
    const { port } = fakePort(READY, { newTab: false, copyError: new Error('nope') });
    expect(await startNewSessionInExtension(request(), port)).toMatchObject({
      promptSeeded: false,
      promptCopied: false,
    });
  });
});

describe('newSessionFallbackNotice', () => {
  it('explains the folder fallback and delegates the shared reasons', () => {
    expect(newSessionFallbackNotice('folder-not-primary', 'auto')?.text).toContain(
      'first workspace folder',
    );
    expect(newSessionFallbackNotice('setting-terminal', 'terminal')).toBeUndefined();
    expect(newSessionFallbackNotice('open-failed', 'auto')?.warn).toBe(true);
    expect(newSessionFallbackNotice('not-installed', 'extension')?.warn).toBe(true);
    expect(newSessionFallbackNotice('not-installed', 'auto')).toBeUndefined();
  });
});
