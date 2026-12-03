import { sameDirectory } from './cwd';
import { NEW_TAB_TIMEOUT_MS } from './existingTab';
import type { SeedMode } from './launchPlan';
import { extensionSeed, fallbackNotice } from './openTarget';
import type {
  ClaudeExtensionPort,
  ExtensionAvailability,
  FallbackNotice,
  OpenInMode,
  TerminalReason,
} from './openTarget';

/**
 * Starting a NEW session (no id to resume). Same targets as opening a linked one, but the
 * Claude Code extension decides the folder itself: it starts sessions in the folder open in
 * the window (the first workspace folder; there is no argument to choose another one).
 */

export type NewSessionTerminalReason =
  | Extract<
      TerminalReason,
      | 'setting-terminal'
      | 'not-installed'
      | 'not-active'
      | 'command-missing'
      | 'extension-uses-terminal'
      | 'open-failed'
    >
  | 'folder-not-primary';

export interface NewSessionRequest {
  mode: OpenInMode;
  /** Folder the session must run in. */
  cwd: string;
  workspaceFolders: readonly string[];
  seedMode: SeedMode;
  /** Already sanitized prompt text, or undefined when there is nothing to seed. */
  promptText: string | undefined;
}

export type NewSessionResult =
  | {
      via: 'extension';
      /** A new tab was confirmed and Claude Code applied the prompt to its input. */
      promptSeeded: boolean;
      promptCopied: boolean;
      /** The extension starts in the first workspace folder, which is not `cwd`. */
      folderMismatch: boolean;
    }
  | { via: 'terminal'; reason: NewSessionTerminalReason; error?: string };

/**
 * Seed mode for a new session. `argument` would make `claude` submit the text at once, and
 * `none` would leave the session without the pull request context, so a new session types
 * the text (or copies it) and always leaves submitting to the user.
 */
export function newSessionSeedMode(configured: SeedMode): 'terminalText' | 'clipboard' {
  return configured === 'clipboard' || configured === 'none' ? 'clipboard' : 'terminalText';
}

/** The folder the Claude Code extension starts a new session in. */
export function extensionFolder(workspaceFolders: readonly string[]): string | undefined {
  return workspaceFolders[0];
}

/** Why a new session cannot go to the extension, or undefined when it can. */
export function newSessionTerminalReason(
  request: Pick<NewSessionRequest, 'mode' | 'cwd' | 'workspaceFolders'>,
  availability: ExtensionAvailability,
): NewSessionTerminalReason | undefined {
  if (request.mode === 'terminal') {
    return 'setting-terminal';
  }
  if (!availability.installed) {
    return 'not-installed';
  }
  if (!availability.active) {
    return 'not-active';
  }
  if (!availability.commandRegistered) {
    return 'command-missing';
  }
  if (request.mode === 'auto') {
    if (availability.usesTerminal) {
      return 'extension-uses-terminal';
    }
    const primary = extensionFolder(request.workspaceFolders);
    if (primary === undefined || !sameDirectory(request.cwd, primary)) {
      return 'folder-not-primary';
    }
  }
  return undefined;
}

/**
 * Tries the Claude Code extension for a new session; any reason it cannot be used yields a
 * terminal result so the caller runs the terminal path. Never throws, never submits the
 * prompt. A new session cannot be "already open", so when no new tab shows up the prompt is
 * copied to the clipboard instead.
 */
export async function startNewSessionInExtension(
  request: NewSessionRequest,
  port: ClaudeExtensionPort,
): Promise<NewSessionResult> {
  if (request.mode === 'terminal') {
    return { via: 'terminal', reason: 'setting-terminal' };
  }
  const availability = await port.probe();
  const reason = newSessionTerminalReason(request, availability);
  if (reason) {
    return { via: 'terminal', reason };
  }

  const seed = extensionSeed(request.seedMode, request.promptText);
  const tabsBefore = seed.prompt === undefined ? 0 : port.claudeTabLabels().length;
  try {
    await port.open(undefined, seed.prompt);
  } catch (error) {
    return {
      via: 'terminal',
      reason: 'open-failed',
      error: error instanceof Error ? error.message : String(error),
    };
  }

  const toCopy =
    seed.prompt !== undefined && !(await port.waitForNewClaudeTab(tabsBefore, NEW_TAB_TIMEOUT_MS));
  const promptSeeded = seed.prompt !== undefined && !toCopy;
  let promptCopied = false;
  const clipboardText = toCopy ? seed.prompt : seed.clipboard;
  if (clipboardText) {
    try {
      await port.copyToClipboard(clipboardText);
      promptCopied = true;
    } catch {
      // The tab is open; a failed copy only means there is nothing to paste.
    }
  }
  const primary = extensionFolder(request.workspaceFolders);
  return {
    via: 'extension',
    promptSeeded,
    promptCopied,
    folderMismatch: primary === undefined || !sameDirectory(request.cwd, primary),
  };
}

/** Why a new session opened in a terminal although the extension was a candidate; undefined when expected. */
export function newSessionFallbackNotice(
  reason: NewSessionTerminalReason,
  mode: OpenInMode,
): FallbackNotice | undefined {
  if (reason === 'folder-not-primary') {
    return {
      text: 'The Claude Code extension starts new sessions in the first workspace folder, which is not the folder of this pull request; started a terminal in the right folder instead. Set bitbucketPr.claude.openIn to "extension" to use the extension anyway.',
      warn: false,
    };
  }
  return fallbackNotice(reason, mode);
}
