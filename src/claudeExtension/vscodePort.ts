import * as vscode from 'vscode';
import { tabLabelMatches } from '../session/existingTab';
import {
  CLAUDE_EXTENSION_ID,
  CLAUDE_MENTION_COMMAND,
  CLAUDE_OPEN_COMMAND,
  type ClaudeExtensionPort,
  type ExtensionAvailability,
} from '../session/openTarget';
import type { Logger } from '../util/logger';
import { writePromptFile } from './promptFiles';

const MISSING: ExtensionAvailability = {
  installed: false,
  active: false,
  commandRegistered: false,
  mentionCommandRegistered: false,
  usesTerminal: false,
};

/** Claude Code creates its editor tabs with this webview panel type (`bl`, 2.1.333). */
const CLAUDE_PANEL_TYPE = 'claudeVSCodePanel';
/** Focuses the chat input when no editor selection exists (checked in 2.1.333). */
const CLAUDE_FOCUS_COMMAND = 'claude-vscode.focus';
const PASTE_COMMAND = 'editor.action.clipboardPasteAction';

const POLL_INTERVAL_MS = 50;
/** The visibility of a revealed webview reaches the extension host a moment after the tab does. */
const SETTLE_MS = 350;
/** Time for the chat input to take focus before a paste. */
const FOCUS_INPUT_MS = 300;
/** How long a label match is awaited before any Claude Code tab is accepted. */
const LABEL_MATCH_MS = 1000;

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(condition: () => boolean, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() >= deadline) {
      return false;
    }
    await sleep(POLL_INTERVAL_MS);
  }
  return true;
}

function isClaudeTab(tab: vscode.Tab): boolean {
  return (
    tab.input instanceof vscode.TabInputWebview && tab.input.viewType.includes(CLAUDE_PANEL_TYPE)
  );
}

function claudeTabs(): vscode.Tab[] {
  return vscode.window.tabGroups.all.flatMap((group) => group.tabs.filter(isClaudeTab));
}

function activeTab(): vscode.Tab | undefined {
  return vscode.window.tabGroups.activeTabGroup.activeTab;
}

/**
 * Adapter to the official Claude Code extension. It goes through `executeCommand` rather
 * than a `vscode://` URI because the URI scheme differs between VS Code forks.
 * `promptDirectory` is where prompt files for already-open sessions are written.
 */
export function createClaudeExtensionPort(
  log: Logger,
  promptDirectory: string,
): ClaudeExtensionPort {
  return {
    async probe() {
      const extension = vscode.extensions.getExtension(CLAUDE_EXTENSION_ID);
      if (!extension) {
        return MISSING;
      }
      const found = { ...MISSING, installed: true };
      if (!extension.isActive) {
        try {
          await extension.activate();
        } catch (error) {
          log.warn(
            `Could not activate ${CLAUDE_EXTENSION_ID}: ${error instanceof Error ? error.message : String(error)}`,
          );
          return found;
        }
      }
      const commands = await vscode.commands.getCommands(true);
      return {
        ...found,
        active: true,
        commandRegistered: commands.includes(CLAUDE_OPEN_COMMAND),
        mentionCommandRegistered: commands.includes(CLAUDE_MENTION_COMMAND),
        usesTerminal:
          vscode.workspace.getConfiguration('claudeCode').get<boolean>('useTerminal') === true,
      };
    },
    async open(sessionId, prompt) {
      await vscode.commands.executeCommand(CLAUDE_OPEN_COMMAND, sessionId, prompt);
    },
    copyToClipboard: (text) => Promise.resolve(vscode.env.clipboard.writeText(text)),
    claudeTabLabels: () => claudeTabs().map((tab) => tab.label),
    waitForNewClaudeTab: (previousCount, timeoutMs) =>
      waitFor(() => claudeTabs().length > previousCount, timeoutMs),
    async waitForActiveClaudeTab(title, timeoutMs) {
      const isActive = (matchLabel: boolean): boolean => {
        const tab = activeTab();
        return (
          tab !== undefined &&
          isClaudeTab(tab) &&
          (!matchLabel || tabLabelMatches(tab.label, title))
        );
      };
      const started = Date.now();
      const labelled =
        title !== undefined &&
        (await waitFor(() => isActive(true), Math.min(LABEL_MATCH_MS, timeoutMs)));
      const found =
        labelled ||
        (await waitFor(() => isActive(false), Math.max(0, timeoutMs - (Date.now() - started))));
      if (found) {
        await sleep(SETTLE_MS);
      }
      return found && isActive(false);
    },
    writePromptFile: (stem, text) => writePromptFile(promptDirectory, stem, text),
    async mentionFile(filePath) {
      await vscode.commands.executeCommand(CLAUDE_MENTION_COMMAND, vscode.Uri.file(filePath));
    },
    async pasteIntoActiveChat() {
      const tab = activeTab();
      if (!tab || !isClaudeTab(tab)) {
        throw new Error('No Claude Code tab is active.');
      }
      // The focus command would @-mention a selection in the active text editor.
      if (vscode.window.activeTextEditor?.selection.isEmpty !== false) {
        await vscode.commands.executeCommand(CLAUDE_FOCUS_COMMAND);
        await sleep(FOCUS_INPUT_MS);
      }
      const now = activeTab();
      if (!now || !isClaudeTab(now)) {
        throw new Error('No Claude Code tab is active.');
      }
      await vscode.commands.executeCommand(PASTE_COMMAND);
    },
  };
}
