import * as fs from 'node:fs';
import * as os from 'node:os';
import * as vscode from 'vscode';
import type { Controller } from '../controller';
import { buildThreads } from '../poll/threads';
import type { CommentThread } from '../poll/threads';
import { chooseCwd } from '../session/cwd';
import { buildLaunchPlan } from '../session/launchPlan';
import { resolveSessionLink } from '../session/link';
import type { SessionLink } from '../session/link';
import { isSessionId, normalizeSessionId } from '../session/marker';
import { fallbackNotice, openInClaudeExtension } from '../session/openTarget';
import type { ClaudeExtensionPort, OpenInMode, OpenResult } from '../session/openTarget';
import { buildPrompt } from '../session/prompt';
import type { SessionSummary } from '../session/sessionIndex';
import { shortenPath } from '../session/sessionRanking';
import type { ClaudeTerminals } from '../terminal/claudeTerminals';
import type { Logger } from '../util/logger';
import { pickClaudeSession } from './sessionPicker';
import { asNodeArg, resolvePr } from './target';

/** The two ways a linked session can be opened. */
export interface SessionLaunchers {
  terminals: ClaudeTerminals;
  extension: ClaudeExtensionPort;
}

function workspaceFolderPaths(): string[] {
  return (vscode.workspace.workspaceFolders ?? [])
    .filter((f) => f.uri.scheme === 'file')
    .map((f) => f.uri.fsPath);
}

/** Asks which folder a session ran in; undefined when the user cancels. */
async function askWorkingDirectory(): Promise<string | undefined> {
  const choices = [
    ...workspaceFolderPaths().map((folder) => ({
      label: folder,
      description: 'workspace folder',
      folder: folder as string | undefined,
    })),
    { label: '$(folder) Choose another folder...', description: undefined, folder: undefined },
  ];
  const picked = await vscode.window.showQuickPick(choices, {
    title: 'Working directory of that session',
    placeHolder: 'Claude Code resumes sessions per working directory',
  });
  if (!picked) {
    return undefined;
  }
  if (picked.folder) {
    return picked.folder;
  }
  const chosen = await vscode.window.showOpenDialog({
    canSelectFolders: true,
    canSelectFiles: false,
    canSelectMany: false,
  });
  return chosen?.[0]?.fsPath;
}

interface SessionChoice {
  sessionId: string;
  cwd: string;
  title?: string;
}

/** Manual fallback: a pasted UUID, enriched from the local index when that session is known. */
async function chooseSessionById(
  prId: number,
  known: SessionSummary[],
): Promise<SessionChoice | undefined> {
  const entered = await vscode.window.showInputBox({
    title: `Link Claude Code session to PR #${prId}`,
    prompt:
      'Claude Code session ID (UUID), for example from "claude --resume" or $CLAUDE_CODE_SESSION_ID',
    ignoreFocusOut: true,
    validateInput: (value) =>
      isSessionId(value.trim()) ? undefined : 'Enter a valid session UUID',
  });
  if (!entered) {
    return undefined;
  }
  const sessionId = normalizeSessionId(entered);
  const match = known.find((s) => s.id === sessionId);
  const cwd = match?.cwd ?? (await askWorkingDirectory());
  return cwd ? { sessionId, cwd, ...(match ? { title: match.title } : {}) } : undefined;
}

/**
 * Lists local Claude Code sessions (best matches for this PR first) and stores the picked
 * one as the PR's manual link after an explicit confirmation. "Link and open" resumes it
 * straight away.
 */
export async function linkSession(
  controller: Controller,
  launchers: SessionLaunchers,
  log: Logger,
  arg: unknown,
): Promise<void> {
  const snapshot = await resolvePr(controller, arg);
  if (!snapshot) {
    return;
  }
  const picked = await pickClaudeSession(
    {
      title: `Link Claude Code session to PR #${snapshot.pr.id}`,
      sourceBranch: snapshot.pr.sourceBranch,
      workspaceFolders: workspaceFolderPaths(),
      limit: controller.currentSettings().claude.sessionListLimit,
    },
    log,
  );
  if (!picked) {
    return;
  }

  let choice: SessionChoice | undefined;
  if (picked.kind === 'manual') {
    choice = await chooseSessionById(snapshot.pr.id, picked.known);
  } else {
    const cwd = picked.session.cwd ?? (await askWorkingDirectory());
    choice = cwd ? { sessionId: picked.session.id, cwd, title: picked.session.title } : undefined;
  }
  if (!choice || !isSessionId(choice.sessionId)) {
    return;
  }

  const answer = await vscode.window.showInformationMessage(
    `Link this Claude Code session to PR #${snapshot.pr.id}?`,
    {
      modal: true,
      detail: [
        choice.title ? `"${choice.title}"` : `Session ${choice.sessionId}`,
        `Folder: ${shortenPath(choice.cwd, os.homedir())}`,
      ].join('\n'),
    },
    'Link',
    'Link and open',
  );
  if (!answer) {
    return;
  }

  await controller.links.set(snapshot.key, {
    sessionId: choice.sessionId,
    cwd: choice.cwd,
    linkedAt: new Date().toISOString(),
    ...(choice.title ? { title: choice.title } : {}),
  });
  await controller.persistAndNotify();
  if (answer === 'Link and open') {
    await openClaudeSession(controller, launchers, log, { prKey: snapshot.key });
  } else {
    void vscode.window.showInformationMessage(
      `Linked a Claude Code session to PR #${snapshot.pr.id}.`,
    );
  }
}

export async function unlinkSession(controller: Controller, arg: unknown): Promise<void> {
  const snapshot = await resolvePr(controller, arg);
  if (!snapshot) {
    return;
  }
  if (!controller.links.get(snapshot.key)) {
    void vscode.window.showInformationMessage(
      resolveSessionLink(undefined, snapshot.pr.description)
        ? 'The session link comes from the Claude-Session marker in the PR description; remove it there.'
        : 'No manual session link to remove.',
    );
    return;
  }
  await controller.links.remove(snapshot.key);
  await controller.persistAndNotify();
}

function selectThreads(
  threads: CommentThread[],
  commentIds: number[] | undefined,
): CommentThread[] {
  if (!commentIds || commentIds.length === 0) {
    return threads;
  }
  return threads
    .filter((t) => commentIds.some((id) => id === t.root.id || t.replies.some((r) => r.id === id)))
    .map((t) => ({ ...t, resolved: false })); // an explicitly chosen thread is always seeded
}

async function ensureDirectory(cwd: string | undefined): Promise<string | undefined | null> {
  if (cwd && fs.existsSync(cwd) && fs.statSync(cwd).isDirectory()) {
    return cwd;
  }
  const fallback = workspaceFolderPaths()[0];
  const options = [cwd ? 'Use workspace folder' : undefined, 'Pick directory'].filter(
    (o): o is string => o !== undefined,
  );
  const choice = await vscode.window.showWarningMessage(
    cwd
      ? `The session directory does not exist: ${cwd}`
      : 'No working directory is known for this session.',
    ...options,
  );
  if (choice === 'Use workspace folder') {
    return fallback ?? null;
  }
  if (choice === 'Pick directory') {
    const chosen = await vscode.window.showOpenDialog({
      canSelectFolders: true,
      canSelectFiles: false,
      canSelectMany: false,
    });
    return chosen?.[0]?.fsPath ?? null;
  }
  return null;
}

/**
 * User-triggered only. Resolves the session (manual link, then description marker, then
 * "continue latest"), builds the prompt from unresolved comments and starts Claude Code
 * in a terminal. Text is placed, never submitted.
 */
export async function openClaudeSession(
  controller: Controller,
  launchers: SessionLaunchers,
  log: Logger,
  arg: unknown,
): Promise<void> {
  if (!vscode.workspace.isTrusted) {
    void vscode.window.showWarningMessage(
      'Claude Code sessions are not launched in an untrusted workspace.',
    );
    return;
  }
  const snapshot = await resolvePr(controller, arg);
  if (!snapshot) {
    return;
  }
  const settings = controller.currentSettings();
  const link = resolveSessionLink(controller.links.get(snapshot.key), snapshot.pr.description);

  let continueLatest = false;
  if (!link) {
    const choice = await vscode.window.showInformationMessage(
      `No Claude Code session is linked to PR #${snapshot.pr.id}. Continue the most recent session in the workspace folder instead?`,
      'Continue latest session',
      'Link a session...',
    );
    if (choice === 'Link a session...') {
      await linkSession(controller, launchers, log, { prKey: snapshot.key });
      return;
    }
    if (choice !== 'Continue latest session') {
      return;
    }
    continueLatest = true;
  }

  const threads = selectThreads(buildThreads(snapshot.comments), asNodeArg(arg)?.commentIds);
  const prompt = buildPrompt(
    {
      id: snapshot.pr.id,
      title: snapshot.pr.title,
      sourceBranch: snapshot.pr.sourceBranch,
      destinationBranch: snapshot.pr.destinationBranch,
      ...(snapshot.pr.htmlUrl ? { url: snapshot.pr.htmlUrl } : {}),
    },
    threads,
    settings.claude.seedMaxChars,
  );
  const promptText = prompt.includedThreads > 0 ? prompt.text : undefined;
  const folders = workspaceFolderPaths();

  const opened = await openInClaudeExtension(
    {
      mode: settings.claude.openIn,
      sessionId: continueLatest ? undefined : link?.sessionId,
      linkedCwd: link?.cwd,
      workspaceFolders: folders,
      seedMode: settings.claude.seedMode,
      promptText,
    },
    launchers.extension,
  );
  if (opened.via === 'extension') {
    log.info(`Opened Claude Code session for ${snapshot.key} in the Claude Code extension.`);
    reportExtensionOpen(opened, prompt.includedThreads, link?.cwd, settings.claude.openIn);
    return;
  }
  log.info(
    `Opening Claude Code for ${snapshot.key} in a terminal (${opened.reason}${opened.error ? `: ${opened.error}` : ''}).`,
  );
  const notice = fallbackNotice(opened.reason, settings.claude.openIn);
  if (notice) {
    void (notice.warn ? vscode.window.showWarningMessage : vscode.window.showInformationMessage)(
      notice.text,
    );
  }

  const cwd = await ensureDirectory(chooseCwd(link, folders));
  if (cwd === null) {
    return;
  }

  const plan = buildLaunchPlan({
    command: settings.claude.command,
    link: continueLatest ? undefined : (link as SessionLink),
    cwd,
    seedMode: settings.claude.seedMode,
    promptText,
  });

  const result = await launchers.terminals.launch(
    snapshot.key,
    `Claude: PR #${snapshot.pr.id}`,
    plan,
    settings.claude.seedDelayMs,
  );
  if (result === 'launched' && plan.terminalInput) {
    void vscode.window.showInformationMessage(
      `Typed ${prompt.includedThreads} unresolved thread(s) into Claude Code. Review the text and press Enter to send.`,
    );
  } else if (result === 'revealed') {
    void vscode.window.showInformationMessage(
      'That Claude Code terminal is already open; nothing was typed into it.',
    );
  }
}

function reportExtensionOpen(
  opened: Extract<OpenResult, { via: 'extension' }>,
  includedThreads: number,
  linkedCwd: string | undefined,
  mode: OpenInMode,
): void {
  if (opened.promptSeeded) {
    void vscode.window.showInformationMessage(
      `Opened the session in a Claude Code tab with ${includedThreads} unresolved thread(s) in its input. Review the text and press Enter to send. ` +
        '(If that session was already open in a tab, Claude Code does not apply the text.)',
    );
  } else if (opened.promptCopied) {
    void vscode.window.showInformationMessage(
      'Unresolved comments were copied to the clipboard. Paste them into the Claude Code tab when ready.',
    );
  }
  if (opened.cwdOutsideWorkspace && mode === 'extension') {
    void vscode.window.showWarningMessage(
      `The session ran in ${shortenPath(linkedCwd ?? '', os.homedir())}, outside the open workspace folders. ` +
        'The Claude Code extension resumes sessions from the open folder, so it may start a new conversation instead; ' +
        'set bitbucketPr.claude.openIn to "terminal" to resume it in that folder.',
    );
  }
}
