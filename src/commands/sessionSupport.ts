import * as vscode from 'vscode';
import type { PrSnapshot } from '../poll/pollEngine';
import type { PromptPr } from '../session/prompt';

/** Absolute paths of the open `file:` workspace folders. */
export function workspaceFolderPaths(): string[] {
  return (vscode.workspace.workspaceFolders ?? [])
    .filter((f) => f.uri.scheme === 'file')
    .map((f) => f.uri.fsPath);
}

/** True when a session may be launched here (Claude Code is never started in an untrusted workspace). */
export function sessionsAllowed(): boolean {
  if (vscode.workspace.isTrusted) {
    return true;
  }
  void vscode.window.showWarningMessage(
    'Claude Code sessions are not launched in an untrusted workspace.',
  );
  return false;
}

export function promptPr(snapshot: PrSnapshot): PromptPr {
  return {
    id: snapshot.pr.id,
    title: snapshot.pr.title,
    sourceBranch: snapshot.pr.sourceBranch,
    destinationBranch: snapshot.pr.destinationBranch,
    ...(snapshot.pr.htmlUrl ? { url: snapshot.pr.htmlUrl } : {}),
  };
}
