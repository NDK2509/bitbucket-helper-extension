import { isInside } from './cwd';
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

export interface ExtensionAvailability {
  installed: boolean;
  /** Active, or activated successfully by the probe. */
  active: boolean;
  /** The open command is registered. */
  commandRegistered: boolean;
  /** The user switched the Claude Code extension to terminal mode (`claudeCode.useTerminal`). */
  usesTerminal: boolean;
}

export interface ClaudeExtensionPort {
  /** Looks the extension up (activating it when needed); must not throw. */
  probe(): Promise<ExtensionAvailability>;
  /** Opens a session tab; rejects when the command fails. */
  open(sessionId: string, prompt: string | undefined): Promise<void>;
  copyToClipboard(text: string): Promise<void>;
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
}

export type OpenResult =
  | {
      via: 'extension';
      promptSeeded: boolean;
      promptCopied: boolean;
      /** The extension resumes from the open folder, so this session may not be found. */
      cwdOutsideWorkspace: boolean;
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
  try {
    await port.open(sessionId, seed.prompt);
  } catch (error) {
    return {
      via: 'terminal',
      reason: 'open-failed',
      error: error instanceof Error ? error.message : String(error),
    };
  }

  let promptCopied = false;
  if (seed.clipboard) {
    try {
      await port.copyToClipboard(seed.clipboard);
      promptCopied = true;
    } catch {
      // The tab is open; a failed copy only means the user has to paste nothing.
    }
  }
  return {
    via: 'extension',
    promptSeeded: seed.prompt !== undefined,
    promptCopied,
    cwdOutsideWorkspace: isOutsideWorkspace(request.linkedCwd, request.workspaceFolders),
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
