import * as vscode from 'vscode';
import type { LaunchPlan } from '../session/launchPlan';
import type { Logger } from '../util/logger';
import { findExecutable } from './executable';

/** A non-zero exit sooner than this after launch is treated as "could not resume". */
const EARLY_EXIT_MS = 60_000;

interface Entry {
  terminal: vscode.Terminal;
  startedAt: number;
}

/**
 * Launches Claude Code in integrated terminals, one per PR. The process is started
 * directly (`shellPath` + `shellArgs`), never through a shell command line, so neither
 * the executable setting nor comment text is interpreted by a shell. Seed text is typed
 * without Enter; nothing is ever submitted on the user's behalf.
 */
export class ClaudeTerminals implements vscode.Disposable {
  private readonly entries = new Map<string, Entry>();
  private readonly timers = new Set<ReturnType<typeof setTimeout>>();
  private readonly closeSubscription: vscode.Disposable;

  constructor(private readonly log: Logger) {
    this.closeSubscription = vscode.window.onDidCloseTerminal((terminal) =>
      this.onClosed(terminal),
    );
  }

  async launch(
    prKey: string,
    title: string,
    plan: LaunchPlan,
    seedDelayMs: number,
  ): Promise<'launched' | 'revealed' | 'missingBinary'> {
    const existing = this.entries.get(prKey);
    if (existing && existing.terminal.exitStatus === undefined) {
      existing.terminal.show();
      return 'revealed';
    }

    const executable = findExecutable(plan.command);
    if (!executable) {
      const choice = await vscode.window.showErrorMessage(
        `Claude Code executable "${plan.command}" was not found on PATH. Install Claude Code or set bitbucketPr.claude.command.`,
        'Open Settings',
      );
      if (choice) {
        await vscode.commands.executeCommand(
          'workbench.action.openSettings',
          'bitbucketPr.claude.command',
        );
      }
      return 'missingBinary';
    }

    const terminal = vscode.window.createTerminal({
      name: title,
      shellPath: executable,
      shellArgs: plan.args,
      ...(plan.cwd ? { cwd: plan.cwd } : {}),
    });
    this.entries.set(prKey, { terminal, startedAt: Date.now() });
    terminal.show();
    this.log.info(`Launched Claude Code terminal for ${prKey} (${plan.args[0] ?? ''}).`);

    if (plan.clipboardText) {
      await vscode.env.clipboard.writeText(plan.clipboardText);
      void vscode.window.showInformationMessage(
        'Unresolved comments were copied to the clipboard. Paste them into Claude Code when ready.',
      );
    }
    const input = plan.terminalInput;
    if (input) {
      const timer = setTimeout(() => {
        this.timers.delete(timer);
        if (terminal.exitStatus === undefined) {
          terminal.sendText(input, false); // false: never press Enter for the user
        }
      }, seedDelayMs);
      this.timers.add(timer);
    }
    return 'launched';
  }

  private onClosed(terminal: vscode.Terminal): void {
    for (const [key, entry] of this.entries) {
      if (entry.terminal !== terminal) {
        continue;
      }
      this.entries.delete(key);
      const code = terminal.exitStatus?.code;
      if (code !== undefined && code !== 0 && Date.now() - entry.startedAt < EARLY_EXIT_MS) {
        this.log.warn(`Claude Code for ${key} exited early with code ${code}.`);
        void vscode.window.showWarningMessage(
          `Claude Code exited right after starting (code ${code}). The session may not exist in that folder; ` +
            'check the folder, link another session, or continue the latest session instead.',
        );
      }
    }
  }

  dispose(): void {
    for (const timer of this.timers) {
      clearTimeout(timer);
    }
    this.timers.clear();
    this.closeSubscription.dispose();
    this.entries.clear();
  }
}
