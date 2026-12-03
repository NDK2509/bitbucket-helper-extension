import * as vscode from 'vscode';
import type { Controller } from '../controller';
import type { OutputChannelLogger } from '../util/outputChannelLogger';
import {
  attachAllUnresolved,
  attachComment,
  clearAttachments,
  copyAttachedPrompt,
  detachComment,
  sendAttachedToClaude,
} from './attachments';
import { signIn, signOut } from './auth';
import { diagnose } from './diagnose';
import { markAllRead, markPrSeen, markRead, openInBitbucket } from './prActions';
import { configureMergeRules } from './mergeRules';
import { addRepository } from './repos';
import { startNewSession } from './newSession';
import { linkSession, openClaudeSession, unlinkSession } from './session';
import type { SessionLaunchers } from './session';

export interface CommandDeps {
  controller: Controller;
  launchers: SessionLaunchers;
  log: OutputChannelLogger;
}

/** Registers every `bitbucket-pr.*` command. */
export function registerCommands({ controller, launchers, log }: CommandDeps): vscode.Disposable[] {
  const register = (id: string, handler: (...args: unknown[]) => unknown): vscode.Disposable =>
    vscode.commands.registerCommand(id, handler);

  return [
    register('bitbucket-pr.signIn', () => signIn(controller)),
    register('bitbucket-pr.signOut', () => signOut(controller)),
    register('bitbucket-pr.refresh', () => controller.refresh()),
    register('bitbucket-pr.addRepository', () => addRepository()),
    register('bitbucket-pr.openSettings', () =>
      vscode.commands.executeCommand('workbench.action.openSettings', 'bitbucketPr'),
    ),
    register('bitbucket-pr.discovery.rescan', () => controller.rescanDiscovery()),
    register('bitbucket-pr.markRead', (arg) => markRead(controller, arg)),
    register('bitbucket-pr.markPrSeen', (arg) => markPrSeen(controller, arg)),
    register('bitbucket-pr.markAllRead', () => markAllRead(controller)),
    register('bitbucket-pr.openInBitbucket', (arg) => openInBitbucket(controller, arg)),
    register('bitbucket-pr.linkSession', (arg) => linkSession(controller, launchers, log, arg)),
    register('bitbucket-pr.unlinkSession', (arg) => unlinkSession(controller, arg)),
    register('bitbucket-pr.openClaudeSession', (arg) =>
      openClaudeSession(controller, launchers, log, arg),
    ),
    register('bitbucket-pr.startNewSession', (arg) =>
      startNewSession(controller, launchers, log, arg),
    ),
    register('bitbucket-pr.attachComment', (arg) => attachComment(controller, arg)),
    register('bitbucket-pr.detachComment', (arg) => detachComment(controller, arg)),
    register('bitbucket-pr.attachAllUnresolved', (arg) => attachAllUnresolved(controller, arg)),
    register('bitbucket-pr.clearAttachments', (arg) => clearAttachments(controller, arg)),
    register('bitbucket-pr.sendAttachedToClaude', (arg) =>
      sendAttachedToClaude(controller, launchers, log, arg),
    ),
    register('bitbucket-pr.copyAttachedPrompt', (arg) => copyAttachedPrompt(controller, arg)),
    register('bitbucket-pr.configureMergeRules', () => configureMergeRules(controller)),
    register('bitbucket-pr.diagnose', () => diagnose(controller, log)),
    register('bitbucket-pr.showLog', () => log.show()),
  ];
}
