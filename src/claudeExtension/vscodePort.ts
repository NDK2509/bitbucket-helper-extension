import * as vscode from 'vscode';
import {
  CLAUDE_EXTENSION_ID,
  CLAUDE_OPEN_COMMAND,
  type ClaudeExtensionPort,
  type ExtensionAvailability,
} from '../session/openTarget';
import type { Logger } from '../util/logger';

const MISSING: ExtensionAvailability = {
  installed: false,
  active: false,
  commandRegistered: false,
  usesTerminal: false,
};

/**
 * Adapter to the official Claude Code extension. It goes through `executeCommand` rather
 * than a `vscode://` URI because the URI scheme differs between VS Code forks.
 */
export function createClaudeExtensionPort(log: Logger): ClaudeExtensionPort {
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
        usesTerminal:
          vscode.workspace.getConfiguration('claudeCode').get<boolean>('useTerminal') === true,
      };
    },
    async open(sessionId, prompt) {
      await vscode.commands.executeCommand(CLAUDE_OPEN_COMMAND, sessionId, prompt);
    },
    copyToClipboard: (text) => Promise.resolve(vscode.env.clipboard.writeText(text)),
  };
}
