import * as path from 'node:path';
import * as vscode from 'vscode';
import { CredentialStore } from './auth/credentialStore';
import { createClaudeExtensionPort } from './claudeExtension/vscodePort';
import { registerCommands } from './commands';
import { NewSessionWatchers } from './commands/newSessionWatchers';
import { suggestFromRemoteOnce } from './commands/repos';
import { SettingsReader } from './config/settings';
import { Controller } from './controller';
import { ClaudeTerminals } from './terminal/claudeTerminals';
import { OutputChannelLogger } from './util/outputChannelLogger';
import { PrTreeProvider } from './views/prTreeProvider';

/** Regaining focus after this long asks Bitbucket again for approvals and conflicts. */
const WINDOW_AWAY_REFRESH_MS = 5 * 60_000;

export function activate(context: vscode.ExtensionContext): void {
  const log = new OutputChannelLogger();
  const credentials = new CredentialStore(context.secrets);
  const settings = new SettingsReader(log);
  const controller = new Controller(context, credentials, settings, log);
  const terminals = new ClaudeTerminals(log);
  const watchers = new NewSessionWatchers(controller, log);
  const launchers = {
    terminals,
    watchers,
    extension: createClaudeExtensionPort(
      log,
      path.join(context.globalStorageUri.fsPath, 'attached-comments'),
    ),
  };
  const tree = new PrTreeProvider();

  const treeView = vscode.window.createTreeView('bitbucketPr.pullRequests', {
    treeDataProvider: tree,
    showCollapseAll: true,
  });
  controller.setViewVisibilityProbe(() => treeView.visible);

  const render = (): void => {
    tree.setRoots(controller.buildTreeNodes(), controller.dotStyle());
    const unread = controller.unreadTotal();
    treeView.badge =
      unread > 0 ? { value: unread, tooltip: `${unread} unread pull request item(s)` } : undefined;
  };

  let blurredAt: number | undefined;
  context.subscriptions.push(
    treeView.onDidChangeVisibility((event) => {
      if (event.visible) {
        controller.refreshStatusOnReturn();
      }
    }),
    vscode.window.onDidChangeWindowState((state) => {
      if (!state.focused) {
        blurredAt = Date.now();
      } else {
        const away = blurredAt;
        blurredAt = undefined;
        if (away !== undefined && Date.now() - away > WINDOW_AWAY_REFRESH_MS) {
          controller.refreshStatusOnReturn();
        }
      }
    }),
    log,
    credentials,
    controller,
    terminals,
    watchers,
    tree,
    treeView,
    controller.onDidChange(render),
    credentials.onDidChange(() => void controller.initialize()),
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration('bitbucketPr')) {
        void controller.onSettingsChanged();
        const current = settings.read();
        if (settings.shouldWarnAboutBudget(current)) {
          void vscode.window.showWarningMessage(
            'Bitbucket PR Assistant: this interval and repository count may use most of the hourly API budget. Consider a longer poll interval.',
          );
        }
      }
    }),
    vscode.workspace.onDidGrantWorkspaceTrust(() => void controller.onSettingsChanged()),
    ...registerCommands({ controller, launchers, log }),
  );

  render();
  void controller.initialize().then(() => suggestFromRemoteOnce(context, controller));
}

export function deactivate(): void {
  // Everything registered in activate() is disposed through context.subscriptions.
}
