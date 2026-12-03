import { isInside } from './cwd';
import { classifyOpenState, deliverToExistingTab, NEW_TAB_TIMEOUT_MS } from './existingTab';
import type { ExistingTabDelivery, ExistingTabOutcome } from './existingTab';
import type { SeedMode } from './launchPlan';
import { isSessionId, normalizeSessionId } from './marker';

/** `bitbucketPr.claude.openIn`. */
export type OpenInMode = 'auto' | 'extension' | 'terminal';

export const CLAUDE_EXTENSION_ID = 'anthropic.claude-code';

/**
 * The command behind the extension's documented `vscode://anthropic.claude-code/open` URI
 * handler (checked in 2.1.332): `(sessionId?: string, prompt?: string)` opens a new
 * session tab. The prompt is placed in the input box and never submitted.
 */
export const CLAUDE_OPEN_COMMAND = 'claude-vscode.primaryEditor.open';

/**
 * `(...uris)`: @-mentions the given file URIs in the visible Claude Code chat(s) and focuses
 * the input (checked in 2.1.333). It cannot target a session and cannot insert free text.
 */
export const CLAUDE_MENTION_COMMAND = 'claude-vscode.addToChat';

export interface ExtensionAvailability {
  installed: boolean;
  /** Active, or activated successfully by the probe. */
  active: boolean;
  /** The open command is registered. */
  commandRegistered: boolean;
  /** The @-mention command is registered. */
  mentionCommandRegistered: boolean;
  /** The user switched the Claude Code extension to terminal mode (`claudeCode.useTerminal`). */
  usesTerminal: boolean;
}

export interface ClaudeExtensionPort {
  /** Looks the extension up (activating it when needed); must not throw. */
  probe(): Promise<ExtensionAvailability>;
  /**
   * Opens a session tab, or focuses it when the session is already open (the prompt is then
   * dropped by Claude Code). Without a session id it opens a new session. Rejects when the
   * command fails.
   */
  open(sessionId: string | undefined, prompt: string | undefined): Promise<void>;
  copyToClipboard(text: string): Promise<void>;
  /** Labels of the open Claude Code editor tabs. */
  claudeTabLabels(): string[];
  /** True once more than `previousCount` Claude Code tabs exist; false after the timeout. */
  waitForNewClaudeTab(previousCount: number, timeoutMs: number): Promise<boolean>;
  /**
   * True once a Claude Code tab is the active editor (preferably the one labelled after
   * `title`) and has settled; false after the timeout.
   */
  waitForActiveClaudeTab(title: string | undefined, timeoutMs: number): Promise<boolean>;
  /** Writes the prompt to a private file outside the workspace and returns its path. */
  writePromptFile(stem: string, text: string): Promise<string>;
  /** Asks Claude Code to @-mention a file in the focused chat. */
  mentionFile(filePath: string): Promise<void>;
  /** Pastes the clipboard into the focused Claude Code input; rejects when no Claude tab is active. */
  pasteIntoActiveChat(): Promise<void>;
}

export type TerminalReason =
  | 'setting-terminal'
  | 'no-session'
  | 'invalid-session-id'
  | 'not-installed'
  | 'not-active'
  | 'command-missing'
  | 'extension-uses-terminal'
  | 'cwd-outside-workspace'
  | 'open-failed';

export interface OpenRequest {
  mode: OpenInMode;
  /** Undefined means "continue the latest session", which the extension cannot do. */
  sessionId: string | undefined;
  /** Where the linked session ran, when known. */
  linkedCwd: string | undefined;
  workspaceFolders: string[];
  seedMode: SeedMode;
  /** Already sanitized prompt text, or undefined when there is nothing to seed. */
  promptText: string | undefined;
  /** Title of the linked session, used to recognise its tab. */
  sessionTitle: string | undefined;
  /** How the text is handed over when the session turns out to be open already. */
  existingTabDelivery: ExistingTabDelivery;
  /** Safe file name stem for the prompt file (see `promptFileStem`). */
  promptFileStem: string;
}

export type OpenResult =
  | {
      via: 'extension';
      /** A new tab was confirmed and Claude Code applied the prompt to its input. */
      promptSeeded: boolean;
      promptCopied: boolean;
      /** The extension resumes from the open folder, so this session may not be found. */
      cwdOutsideWorkspace: boolean;
      /** Set when the session was already open and the text went through the fallback. */
      existingTab?: ExistingTabOutcome;
    }
  | { via: 'terminal'; reason: TerminalReason; error?: string };

/** True when a known linked directory lies outside every open workspace folder. */
export function isOutsideWorkspace(cwd: string | undefined, folders: string[]): boolean {
  return cwd !== undefined && !folders.some((folder) => isInside(cwd, folder));
}

/** Why the session cannot go to the extension, or undefined when it can. */
export function terminalReason(
  request: OpenRequest,
  availability: ExtensionAvailability,
): TerminalReason | undefined {
  if (request.sessionId === undefined) {
    return 'no-session';
  }
  if (!isSessionId(request.sessionId)) {
    return 'invalid-session-id';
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
    if (isOutsideWorkspace(request.linkedCwd, request.workspaceFolders)) {
      return 'cwd-outside-workspace';
    }
  }
  return undefined;
}

/** What goes into the extension's input box, and what goes to the clipboard instead. */
export function extensionSeed(
  seedMode: SeedMode,
  promptText: string | undefined,
): { prompt?: string; clipboard?: string } {
  if (!promptText) {
    return {};
  }
  switch (seedMode) {
    case 'terminalText':
    case 'argument':
      return { prompt: promptText };
    case 'clipboard':
      return { clipboard: promptText };
    case 'none':
      return {};
  }
}

/**
 * Tries the Claude Code extension; any reason it cannot be used (mode, missing or inactive
 * extension, unknown command, failed call) yields a terminal result so the caller can run
 * the terminal path. Never throws and never submits the prompt.
 */
export async function openInClaudeExtension(
  request: OpenRequest,
  port: ClaudeExtensionPort,
): Promise<OpenResult> {
  if (request.mode === 'terminal') {
    return { via: 'terminal', reason: 'setting-terminal' };
  }
  const availability = await port.probe();
  const reason = terminalReason(request, availability);
  if (reason) {
    return { via: 'terminal', reason };
  }

  const sessionId = normalizeSessionId(request.sessionId as string);
  const seed = extensionSeed(request.seedMode, request.promptText);

  // The prompt only reaches a session that is not open yet. A tab that matches the session
  // title is taken as open, so the prompt is not offered and Claude Code does not show its
  // own "prompt not applied" notice. Otherwise it is offered and the tab count tells.
  const tabsBefore = seed.prompt === undefined ? [] : port.claudeTabLabels();
  const likelyOpen = classifyOpenState(request.sessionTitle, tabsBefore) === 'likely-open';
  const offerPrompt = seed.prompt !== undefined && !likelyOpen;
  try {
    await port.open(sessionId, offerPrompt ? seed.prompt : undefined);
  } catch (error) {
    return {
      via: 'terminal',
      reason: 'open-failed',
      error: error instanceof Error ? error.message : String(error),
    };
  }

  let promptCopied = false;
  let promptSeeded = false;
  let existingTab: ExistingTabOutcome | undefined;
  if (seed.prompt !== undefined) {
    promptSeeded =
      offerPrompt && (await port.waitForNewClaudeTab(tabsBefore.length, NEW_TAB_TIMEOUT_MS));
    if (!promptSeeded) {
      existingTab = await deliverToExistingTab(port, {
        how: likelyOpen ? 'likely-open' : 'prompt-not-applied',
        delivery: request.existingTabDelivery,
        promptText: seed.prompt,
        fileStem: request.promptFileStem,
        sessionTitle: request.sessionTitle,
        mentionCommandRegistered: availability.mentionCommandRegistered,
      });
      promptCopied = existingTab.clipboardCopied;
    }
  } else if (seed.clipboard) {
    try {
      await port.copyToClipboard(seed.clipboard);
      promptCopied = true;
    } catch {
      // The tab is open; a failed copy only means the user has to paste nothing.
    }
  }
  return {
    via: 'extension',
    promptSeeded,
    promptCopied,
    cwdOutsideWorkspace: isOutsideWorkspace(request.linkedCwd, request.workspaceFolders),
    ...(existingTab ? { existingTab } : {}),
  };
}

export interface FallbackNotice {
  text: string;
  warn: boolean;
}

/**
 * The message shown when a session opens in a terminal although the extension was a
 * candidate. Undefined when falling back is the expected outcome and needs no explanation.
 */
export function fallbackNotice(
  reason: TerminalReason,
  mode: OpenInMode,
): FallbackNotice | undefined {
  switch (reason) {
    case 'setting-terminal':
    case 'no-session':
      return undefined;
    case 'not-installed':
      return mode === 'extension'
        ? {
            text: 'The Claude Code extension is not installed; opened a terminal instead.',
            warn: true,
          }
        : undefined;
    case 'extension-uses-terminal':
      return undefined;
    case 'invalid-session-id':
      return {
        text: 'The linked session id is not a valid UUID; opened a terminal instead.',
        warn: true,
      };
    case 'not-active':
      return {
        text: 'The Claude Code extension could not be activated; opened a terminal instead.',
        warn: true,
      };
    case 'command-missing':
      return {
        text: `The Claude Code extension does not provide ${CLAUDE_OPEN_COMMAND} (it may be too old or changed); opened a terminal instead.`,
        warn: true,
      };
    case 'cwd-outside-workspace':
      return {
        text: 'The linked session ran outside the open workspace folders, and the Claude Code extension only resumes sessions from the open folder; opened a terminal in the linked folder instead. Set bitbucketPr.claude.openIn to "extension" to use the extension anyway.',
        warn: false,
      };
    case 'open-failed':
      return {
        text: 'The Claude Code extension could not open the session; opened a terminal instead.',
        warn: true,
      };
  }
}
