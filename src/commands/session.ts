import * as fs from 'node:fs';
import * as os from 'node:os';
import * as vscode from 'vscode';
import type { Controller } from '../controller';
import type { PrSnapshot } from '../poll/pollEngine';
import { buildThreads } from '../poll/threads';
import type { CommentThread } from '../poll/threads';
import { chooseCwd } from '../session/cwd';
import { existingTabNotice, promptFileStem } from '../session/existingTab';
import { buildLaunchPlan } from '../session/launchPlan';
import type { SeedMode } from '../session/launchPlan';
import { resolveSessionLink } from '../session/link';
import type { SessionLink } from '../session/link';
import { isSessionId, normalizeSessionId } from '../session/marker';
import { fallbackNotice, openInClaudeExtension } from '../session/openTarget';
import type { ClaudeExtensionPort, OpenInMode, OpenResult } from '../session/openTarget';
import { buildPrompt } from '../session/prompt';
import type { BuiltPrompt } from '../session/prompt';
import type { SessionSummary } from '../session/sessionIndex';
import { shortenPath } from '../session/sessionRanking';
import type { ClaudeTerminals } from '../terminal/claudeTerminals';
import type { Logger } from '../util/logger';
import { runNewSession } from './newSession';
import type { NewSessionWatchers } from './newSessionWatchers';
import { pickClaudeSession } from './sessionPicker';
import { promptPr, sessionsAllowed, workspaceFolderPaths } from './sessionSupport';
import { asNodeArg, resolvePr } from './target';

/** The two ways a session can be opened, and the watcher that links a session started in a tab. */
export interface SessionLaunchers {
  terminals: ClaudeTerminals;
  extension: ClaudeExtensionPort;
  watchers: NewSessionWatchers;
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

export type LinkOutcome = 'cancelled' | 'linked' | 'linkedAndOpen' | 'startNew';

/**
 * Lists local Claude Code sessions (best matches for this PR first) and stores the picked
 * one as the PR's manual link after an explicit confirmation. `offerOpen` adds the
 * "Link and open" choice (it resumes the session straight away, seeded with all unresolved
 * comments), which callers that open the session themselves leave out. `offerNew` adds a
 * first row that ends the flow with `startNew` (the caller then starts a new session).
 */
export async function pickAndLinkSession(
  controller: Controller,
  log: Logger,
  snapshot: PrSnapshot,
  offerOpen: boolean,
  offerNew: boolean,
): Promise<LinkOutcome> {
  const picked = await pickClaudeSession(
    {
      title: `Link Claude Code session to PR #${snapshot.pr.id}`,
      offerNew,
      sourceBranch: snapshot.pr.sourceBranch,
      workspaceFolders: workspaceFolderPaths(),
      limit: controller.currentSettings().claude.sessionListLimit,
    },
    log,
  );
  if (!picked) {
    return 'cancelled';
  }
  if (picked.kind === 'new') {
    return 'startNew';
  }

  let choice: SessionChoice | undefined;
  if (picked.kind === 'manual') {
    choice = await chooseSessionById(snapshot.pr.id, picked.known);
  } else {
    const cwd = picked.session.cwd ?? (await askWorkingDirectory());
    choice = cwd ? { sessionId: picked.session.id, cwd, title: picked.session.title } : undefined;
  }
  if (!choice || !isSessionId(choice.sessionId)) {
    return 'cancelled';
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
    ...(offerOpen ? ['Link and open'] : []),
  );
  if (!answer) {
    return 'cancelled';
  }

  await controller.links.set(snapshot.key, {
    sessionId: choice.sessionId,
    cwd: choice.cwd,
    linkedAt: new Date().toISOString(),
    ...(choice.title ? { title: choice.title } : {}),
  });
  await controller.persistAndNotify();
  return answer === 'Link and open' ? 'linkedAndOpen' : 'linked';
}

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
  const outcome = await pickAndLinkSession(controller, log, snapshot, true, true);
  if (outcome === 'startNew') {
    await runNewSession(controller, launchers, log, { snapshot });
  } else if (outcome === 'linkedAndOpen') {
    await openClaudeSession(controller, launchers, log, { prKey: snapshot.key });
  } else if (outcome === 'linked') {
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
  return threads.filter((t) =>
    commentIds.some((id) => id === t.root.id || t.replies.some((r) => r.id === id)),
  );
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

export const LINK_EXISTING = 'Link existing session...';
export const START_NEW = 'Start new session';
const CONTINUE_LATEST = 'Continue latest session in the workspace folder';

/**
 * User-triggered only. Resolves the session (manual link, then description marker, then
 * "continue latest"), builds the prompt from unresolved comments (or from the thread the
 * command was invoked on) and opens Claude Code. Text is placed, never submitted.
 */
export async function openClaudeSession(
  controller: Controller,
  launchers: SessionLaunchers,
  log: Logger,
  arg: unknown,
): Promise<void> {
  if (!sessionsAllowed()) {
    return;
  }
  const snapshot = await resolvePr(controller, arg);
  if (!snapshot) {
    return;
  }
  const link = resolveSessionLink(controller.links.get(snapshot.key), snapshot.pr.description);

  if (!link) {
    const choice = await vscode.window.showInformationMessage(
      `No Claude Code session is linked to PR #${snapshot.pr.id}.`,
      LINK_EXISTING,
      START_NEW,
      CONTINUE_LATEST,
    );
    if (choice === LINK_EXISTING) {
      await linkSession(controller, launchers, log, { prKey: snapshot.key });
      return;
    }
    if (choice === START_NEW) {
      const picked = asNodeArg(arg)?.commentIds;
      await runNewSession(controller, launchers, log, {
        snapshot,
        ...(picked && picked.length > 0
          ? {
              handOver: {
                threads: selectThreads(buildThreads(snapshot.comments), picked),
                scope: 'selected' as const,
              },
            }
          : {}),
      });
      return;
    }
    if (choice !== CONTINUE_LATEST) {
      return;
    }
  }

  const commentIds = asNodeArg(arg)?.commentIds;
  const selected = commentIds !== undefined && commentIds.length > 0;
  const prompt = buildPrompt(
    promptPr(snapshot),
    selectThreads(buildThreads(snapshot.comments), commentIds),
    controller.currentSettings().claude.seedMaxChars,
    selected ? 'selected' : 'unresolved',
  );
  await launchClaudeSession(controller, launchers, log, {
    snapshot,
    link,
    prompt,
    seedMode: controller.currentSettings().claude.seedMode,
    subject: `${prompt.includedThreads} ${selected ? 'selected' : 'unresolved'} thread(s)`,
    copyWhenNotTyped: false,
  });
}

export interface LaunchRequest {
  snapshot: PrSnapshot;
  /** Undefined means "continue the most recent session in the folder". */
  link: SessionLink | undefined;
  prompt: BuiltPrompt;
  seedMode: SeedMode;
  /** What the notices call the text, for example "3 attached comment(s)". */
  subject: string;
  /** Copy the text to the clipboard when an already-open terminal could not be typed into. */
  copyWhenNotTyped: boolean;
  /** Adds a "Clear attached comments now" button to notices about unconfirmed delivery. */
  onClearRequested?: () => Promise<void>;
}

/**
 * `delivered`: the text is in Claude's input (typed, passed as the prompt, or placed in a
 * new tab) or on the clipboard by the chosen seed mode. `unconfirmed`: the session was
 * already open, so the text was only copied or requested (@-mention, paste) and may not be in
 * its input. `failed`: nothing was handed over.
 */
export type LaunchOutcome = 'delivered' | 'unconfirmed' | 'failed';

const CLEAR_NOW = 'Clear attached comments now';

function showNotice(
  text: string,
  level: 'info' | 'warn',
  onClearRequested: (() => Promise<void>) | undefined,
): void {
  const show =
    level === 'warn' ? vscode.window.showWarningMessage : vscode.window.showInformationMessage;
  if (!onClearRequested) {
    void show(text);
    return;
  }
  void show(`${text} The attached comments were kept.`, CLEAR_NOW).then((choice) =>
    choice === CLEAR_NOW ? onClearRequested() : undefined,
  );
}

/**
 * Opens Claude Code for a PR (extension tab or terminal, per `bitbucketPr.claude.openIn`)
 * with the prompt placed in its input, never submitted. When the session is already open
 * the text cannot be placed reliably, so it is copied and handed over by the fallback
 * chosen in `bitbucketPr.claude.alreadyOpenDelivery`; the outcome says which case applied.
 */
export async function launchClaudeSession(
  controller: Controller,
  launchers: SessionLaunchers,
  log: Logger,
  request: LaunchRequest,
): Promise<LaunchOutcome> {
  const { snapshot, link, prompt, seedMode, subject } = request;
  const settings = controller.currentSettings();
  const promptText = prompt.includedThreads > 0 ? prompt.text : undefined;
  const folders = workspaceFolderPaths();

  const opened = await openInClaudeExtension(
    {
      mode: settings.claude.openIn,
      sessionId: link?.sessionId,
      linkedCwd: link?.cwd,
      workspaceFolders: folders,
      seedMode,
      promptText,
      sessionTitle: link?.title,
      existingTabDelivery: settings.claude.alreadyOpenDelivery,
      promptFileStem: promptFileStem(snapshot.key),
    },
    launchers.extension,
  );
  if (opened.via === 'extension') {
    log.info(
      `Opened Claude Code session for ${snapshot.key} in the Claude Code extension` +
        (opened.existingTab
          ? ` (already open: ${opened.existingTab.how}, mention ${opened.existingTab.mention}, paste ${opened.existingTab.paste}, clipboard ${opened.existingTab.clipboardCopied ? 'copied' : 'failed'}).`
          : '.'),
    );
    reportExtensionOpen(
      opened,
      subject,
      link?.cwd,
      settings.claude.openIn,
      request.onClearRequested,
    );
    if (opened.existingTab) {
      const { clipboardCopied, mention, paste } = opened.existingTab;
      return clipboardCopied || mention === 'requested' || paste === 'requested'
        ? 'unconfirmed'
        : 'failed';
    }
    return opened.promptSeeded || opened.promptCopied ? 'delivered' : 'failed';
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
    return 'failed';
  }

  const plan = buildLaunchPlan({
    command: settings.claude.command,
    link,
    cwd,
    seedMode,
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
      `Typed ${subject} into Claude Code. Review the text and press Enter to send.`,
    );
  } else if (result === 'revealed') {
    if (request.copyWhenNotTyped && promptText) {
      await vscode.env.clipboard.writeText(promptText);
      showNotice(
        'That Claude Code terminal is already open, so nothing was typed. The text was copied to the clipboard; paste it into Claude Code.',
        'info',
        request.onClearRequested,
      );
      return 'unconfirmed';
    }
    void vscode.window.showInformationMessage(
      'That Claude Code terminal is already open; nothing was typed into it.',
    );
    return 'failed';
  }
  if (result !== 'launched') {
    return 'failed';
  }
  return plan.terminalInput || plan.clipboardText || (seedMode === 'argument' && promptText)
    ? 'delivered'
    : 'failed';
}

function reportExtensionOpen(
  opened: Extract<OpenResult, { via: 'extension' }>,
  subject: string,
  linkedCwd: string | undefined,
  mode: OpenInMode,
  onClearRequested: (() => Promise<void>) | undefined,
): void {
  if (opened.existingTab) {
    showNotice(
      existingTabNotice(opened.existingTab),
      opened.existingTab.clipboardCopied ? 'info' : 'warn',
      onClearRequested,
    );
  } else if (opened.promptSeeded) {
    void vscode.window.showInformationMessage(
      `Opened the session in a new Claude Code tab with ${subject} in its input. Review the text and press Enter to send.`,
    );
  } else if (opened.promptCopied) {
    void vscode.window.showInformationMessage(
      'The comments were copied to the clipboard. Paste them into the Claude Code tab when ready.',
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
