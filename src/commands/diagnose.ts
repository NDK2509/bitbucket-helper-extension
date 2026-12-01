import * as vscode from 'vscode';
import type { Controller } from '../controller';
import { runDiagnostics } from '../diagnose/diagnose';
import type { OutputChannelLogger } from '../util/outputChannelLogger';

/** Command: run the read-only diagnostics and print the report to the output channel. */
export async function diagnose(controller: Controller, log: OutputChannelLogger): Promise<void> {
  if (!controller.isSignedIn) {
    void vscode.window.showWarningMessage('Sign in to Bitbucket first (Bitbucket PR: Sign In).');
    return;
  }
  const settings = controller.currentSettings();
  const lines = await vscode.window.withProgress(
    { location: vscode.ProgressLocation.Notification, title: 'Bitbucket PR: running diagnostics' },
    () =>
      runDiagnostics(controller.client, {
        repositories: settings.repositories,
        includeRoles: settings.includeRoles,
        discoveryMode: settings.discovery.mode,
      }),
  );
  for (const line of lines) {
    log.info(line);
  }
  log.show();
}
