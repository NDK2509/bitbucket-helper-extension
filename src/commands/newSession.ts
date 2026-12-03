import * as fs from 'node:fs';
import * as os from 'node:os';
import * as vscode from 'vscode';
import type { Controller } from '../controller';
import {
  assessBranch,
  describeCommands,
  describeCurrentBranch,
  isSafeBranchName,
  planBranchSwitch,
  whyNoSwitch,
} from '../git/branchSwitch';
import {
  hasCleanTrackedFiles,
  localBranchExists,
  readBitbucketRemotes,
  readCurrentBranch,
  runGitCommands,
} from '../git/gitCli';
import { remoteFor } from '../git/remoteParser';
import type { PrSnapshot } from '../poll/pollEngine';
import { buildThreads } from '../poll/threads';
import type { CommentThread } from '../poll/threads';
import { buildLaunchPlan } from '../session/launchPlan';
import { resolveSessionLink } from '../session/link';
import { generateSessionId, newSessionLink, newSessionTitle } from '../session/newSession';
import { selectFolder } from '../session/newSessionFolder';
import { buildNewSessionPrompt, threadsForNewSession } from '../session/newSessionPrompt';
import type { NewSessionPrompt } from '../session/newSessionPrompt';
import {
  extensionFolder,
  newSessionFallbackNotice,
  newSessionSeedMode,
  startNewSessionInExtension,
} from '../session/newSessionTarget';
import type { NewSessionResult } from '../session/newSessionTarget';
import type { PromptScope } from '../session/prompt';
import { snapshotSessionIds } from '../session/sessionIndex';
import { shortenPath } from '../session/sessionRanking';
import type { Logger } from '../util/logger';
import { oneLine } from '../util/text';
import type { SessionLaunchers } from './session';
import { promptPr, sessionsAllowed, workspaceFolderPaths } from './sessionSupport';
import { resolvePr } from './target';

/** Slack for clocks and file systems when comparing a transcript's mtime to the launch time. */
const LAUNCH_SLACK_MS = 2000;

export interface NewSessionRun {
  snapshot: PrSnapshot;
  /** Threads to start with (the "send attached" path); otherwise the attached, else the unresolved ones. */
  handOver?: { threads: CommentThread[]; scope: PromptScope };
}

export interface NewSessionOutcome {
  /** The text is in Claude's input or on the clipboard. */
  delivered: boolean;
  /** Root ids of the threads that made it into the text. */
  includedRootIds: number[];
  scope: PromptScope;
}

type LinkMode = 'link' | 'replace' | 'keep';

const REPLACE_LINK = 'Start and replace link';
const KEEP_LINK = 'Start and keep link';

/** A PR that already has a link needs an explicit decision before a new session may replace it. */
async function chooseLinkMode(
  controller: Controller,
  snapshot: PrSnapshot,
): Promise<{ mode: LinkMode; replacesSessionId?: string } | undefined> {
  const existing = resolveSessionLink(controller.links.get(snapshot.key), snapshot.pr.description);
  if (!existing) {
    return { mode: 'link' };
  }
  const answer = await vscode.window.showWarningMessage(
    `PR #${snapshot.pr.id} is already linked to a Claude Code session. Start a new session anyway?`,
    {
      modal: true,
      detail: [
        existing.title
          ? `Linked session: "${existing.title}"`
          : `Linked session: ${existing.sessionId}`,
        existing.source === 'description'
          ? 'The link comes from the Claude-Session marker in the PR description; a new link made here takes precedence over it.'
          : undefined,
        'Replacing the link means "Open Claude Code Session" will resume the new session from now on.',
      ]
        .filter((line): line is string => line !== undefined)
        .join('\n'),
    },
    REPLACE_LINK,
    KEEP_LINK,
  );
  if (answer === REPLACE_LINK) {
    return { mode: 'replace', replacesSessionId: existing.sessionId };
  }
  return answer === KEEP_LINK ? { mode: 'keep' } : undefined;
}

const CHOOSE_OTHER = '$(folder) Choose another folder...';

async function pickFolder(
  title: string,
  folders: string[],
  allowOther: boolean,
): Promise<string | undefined> {
  const items = [
    ...folders.map((folder) => ({
      label: shortenPath(folder, os.homedir()),
      folder: folder as string | undefined,
    })),
    ...(allowOther ? [{ label: CHOOSE_OTHER, folder: undefined }] : []),
  ];
  const picked = await vscode.window.showQuickPick(items, {
    title,
    placeHolder: 'The new Claude session starts in this folder',
    ignoreFocusOut: true,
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
    title,
  });
  return chosen?.[0]?.fsPath;
}

/**
 * The folder the session starts in: the workspace folder whose git remote is the PR's
 * repository. Several or no match are put to the user. Undefined when cancelled.
 */
async function chooseWorkingFolder(snapshot: PrSnapshot, log: Logger): Promise<string | undefined> {
  const repo = `${snapshot.repo.workspace}/${snapshot.repo.slug}`;
  const candidates = await Promise.all(
    workspaceFolderPaths().map(async (folder) => ({
      folder,
      remotes: await readBitbucketRemotes(folder),
    })),
  );
  const selection = selectFolder(candidates, snapshot.repo);
  if (selection.kind === 'single') {
    log.info(
      `New session for ${snapshot.key}: using folder whose remote "${selection.remote.name}" is ${repo}.`,
    );
    return selection.folder;
  }
  return pickFolder(
    selection.reason === 'several'
      ? `Several open folders have a remote for ${repo}. Where should the new session run?`
      : `No open folder has a git remote for ${repo}. Where should the new session run?`,
    selection.folders,
    true,
  );
}

const SWITCH = 'Fetch and check out';
const START_ANYWAY = 'Start anyway';
const START_WITHOUT_SWITCHING = 'Start without switching';

/**
 * Warns when the folder is not on the PR's source branch and, only when it is simple and
 * safe (clean tracked files, a remote for the PR repository, an ordinary branch name),
 * offers `git fetch` + `git checkout` after a modal confirmation. Returns false when the
 * user cancels or the switch fails; the working tree is never changed otherwise.
 */
async function ensureBranch(folder: string, snapshot: PrSnapshot, log: Logger): Promise<boolean> {
  const source = snapshot.pr.sourceBranch;
  const current = await readCurrentBranch(folder);
  if (assessBranch(current, source) !== 'differs') {
    return true; // on the PR branch, or not a git checkout at all
  }
  const shortSource = oneLine(source, 100);
  const headline = `This folder is on ${oneLine(describeCurrentBranch(current), 120)}, but PR #${snapshot.pr.id} comes from branch "${shortSource}".`;

  const remote = remoteFor(await readBitbucketRemotes(folder), snapshot.repo)?.name;
  const safe = isSafeBranchName(source);
  const plan = planBranchSwitch({
    sourceBranch: source,
    remote,
    localExists: safe && (await localBranchExists(folder, source)),
    clean: await hasCleanTrackedFiles(folder),
  });

  if (!plan.offer) {
    log.info(
      `New session for ${snapshot.key}: branch differs, no checkout offered (${plan.reason}).`,
    );
    const answer = await vscode.window.showWarningMessage(
      headline,
      {
        modal: true,
        detail: `The branch is not switched automatically because ${whyNoSwitch(plan.reason)}. Claude is told to check the branch before it changes code.\n\nFolder: ${shortenPath(folder, os.homedir())}`,
      },
      START_ANYWAY,
    );
    return answer === START_ANYWAY;
  }

  const answer = await vscode.window.showWarningMessage(
    headline,
    {
      modal: true,
      detail: [
        `Folder: ${shortenPath(folder, os.homedir())}`,
        '',
        'Check out the PR branch? This runs, in that folder:',
        describeCommands(plan.commands),
        '',
        'No force flags are used and tracked files have no uncommitted changes. An existing local branch is checked out as it is (it is not updated; run git pull yourself if needed). Git refuses by itself if an untracked file is in the way.',
      ].join('\n'),
    },
    SWITCH,
    START_WITHOUT_SWITCHING,
  );
  if (answer === START_WITHOUT_SWITCHING) {
    return true;
  }
  if (answer !== SWITCH) {
    return false;
  }
  const run = await vscode.window.withProgress(
    { location: vscode.ProgressLocation.Notification, title: `Checking out ${shortSource}...` },
    () => runGitCommands(folder, plan.commands),
  );
  if (run.ok) {
    log.info(`New session for ${snapshot.key}: checked out ${shortSource}.`);
    return true;
  }
  log.warn(`New session for ${snapshot.key}: "${run.command}" failed.`);
  void vscode.window.showErrorMessage(
    `Could not check out "${shortSource}": ${oneLine(run.message, 300)} Nothing was started.`,
  );
  return false;
}

/** The folder and its resolved real path (a transcript may record either). */
function folderAliases(folders: (string | undefined)[]): string[] {
  const all = new Set<string>();
  for (const folder of folders) {
    if (!folder) {
      continue;
    }
    all.add(folder);
    try {
      all.add(fs.realpathSync(folder));
    } catch {
      // Not resolvable: the plain path is all there is.
    }
  }
  return [...all];
}

function describeText(prompt: NewSessionPrompt, scope: PromptScope): string {
  if (prompt.includedThreads === 0) {
    return 'the pull request context';
  }
  return `the pull request context and ${prompt.includedThreads} ${scope === 'selected' ? 'attached comment(s)' : 'unresolved thread(s)'}`;
}

const REQUEST_HINT =
  ' Replace the "My request" line with what you want, for example "Review this pull request".';

function warnAboutComments(prompt: NewSessionPrompt, scope: PromptScope, maxChars: number): void {
  if (prompt.commentsTooLarge) {
    void vscode.window.showWarningMessage(
      `The first comment alone is larger than bitbucketPr.claude.seedMaxChars (${maxChars}), so the new session starts with the pull request context only. Raise the limit to send comments.`,
    );
  } else if (prompt.omittedThreads > 0) {
    void vscode.window.showWarningMessage(
      `${prompt.omittedThreads} comment(s) did not fit into bitbucketPr.claude.seedMaxChars and were left out of the text (the text lists them).` +
        (scope === 'selected' ? ' They stay attached.' : ''),
    );
  }
}

/**
 * Starts a NEW Claude Code session for a PR, in the folder of its repository, with the PR
 * context (and the attached or unresolved comments) typed into the input but never
 * submitted, and links it to the PR. User-triggered; undefined when cancelled or not started.
 */
export async function runNewSession(
  controller: Controller,
  launchers: SessionLaunchers,
  log: Logger,
  run: NewSessionRun,
): Promise<NewSessionOutcome | undefined> {
  const { snapshot } = run;
  const settings = controller.currentSettings().claude;

  const linkChoice = await chooseLinkMode(controller, snapshot);
  if (!linkChoice) {
    return undefined;
  }
  const folder = await chooseWorkingFolder(snapshot, log);
  if (!folder || !(await ensureBranch(folder, snapshot, log))) {
    return undefined;
  }

  const chosen =
    run.handOver ??
    threadsForNewSession(buildThreads(snapshot.comments), controller.attachments.ids(snapshot.key));
  const prompt = buildNewSessionPrompt({
    pr: promptPr(snapshot),
    repo: `${snapshot.repo.workspace}/${snapshot.repo.slug}`,
    threads: chosen.threads,
    scope: chosen.scope,
    maxChars: settings.seedMaxChars,
  });
  warnAboutComments(prompt, chosen.scope, settings.seedMaxChars);

  const seedMode = newSessionSeedMode(settings.seedMode);
  const folders = workspaceFolderPaths();
  const linking = linkChoice.mode !== 'keep';
  // Taken before the tab opens, so a transcript that is already there is never mistaken for the new one.
  const baseline =
    linking && settings.openIn !== 'terminal' ? await snapshotSessionIds() : undefined;
  const launchedAtMs = Date.now() - LAUNCH_SLACK_MS;

  const opened = await startNewSessionInExtension(
    {
      mode: settings.openIn,
      cwd: folder,
      workspaceFolders: folders,
      seedMode,
      promptText: prompt.text,
    },
    launchers.extension,
  );

  const outcome = (delivered: boolean): NewSessionOutcome => ({
    delivered,
    includedRootIds: prompt.includedRootIds,
    scope: chosen.scope,
  });
  const subject = describeText(prompt, chosen.scope);
  const hint = prompt.includedThreads === 0 ? REQUEST_HINT : '';

  if (opened.via === 'extension') {
    log.info(`Started a new Claude Code session for ${snapshot.key} in the Claude Code extension.`);
    reportExtensionStart(opened, subject, hint, linking, settings.openIn, folder);
    if (linking && baseline) {
      launchers.watchers.watch({
        prKey: snapshot.key,
        prId: snapshot.pr.id,
        sourceBranch: snapshot.pr.sourceBranch,
        cwds: folderAliases([folder, extensionFolder(folders)]),
        baseline,
        launchedAtMs,
        autoLink: settings.newSessionAutoLink,
        replacesSessionId: linkChoice.replacesSessionId,
      });
    }
    return outcome(opened.promptSeeded || opened.promptCopied);
  }

  log.info(
    `Starting a new Claude Code session for ${snapshot.key} in a terminal (${opened.reason}${opened.error ? `: ${opened.error}` : ''}).`,
  );
  const notice = newSessionFallbackNotice(opened.reason, settings.openIn);
  if (notice) {
    void (notice.warn ? vscode.window.showWarningMessage : vscode.window.showInformationMessage)(
      notice.text,
    );
  }

  const sessionId = generateSessionId();
  const plan = buildLaunchPlan({
    command: settings.command,
    link: undefined,
    newSessionId: sessionId,
    cwd: folder,
    seedMode,
    promptText: prompt.text,
  });
  const result = await launchers.terminals.launch(
    snapshot.key,
    `Claude: PR #${snapshot.pr.id}`,
    plan,
    settings.seedDelayMs,
  );
  if (result === 'revealed') {
    void vscode.window.showInformationMessage(
      `A Claude Code terminal for PR #${snapshot.pr.id} is already open, so no new session was started. Close that terminal first.`,
    );
    return undefined;
  }
  if (result !== 'launched') {
    return undefined;
  }

  const link = newSessionLink(sessionId, folder, newSessionTitle(snapshot.pr.id));
  let linked = false;
  if (linking && settings.newSessionAutoLink) {
    await controller.links.set(snapshot.key, link);
    await controller.persistAndNotify();
    linked = true;
  }
  const started = plan.terminalInput
    ? `Started a new Claude session for PR #${snapshot.pr.id} and typed ${subject} into it. Review the text and press Enter to send.${hint}`
    : `Started a new Claude session for PR #${snapshot.pr.id}; ${subject} was copied to the clipboard. Paste it into Claude Code when ready.${hint}`;
  if (linked) {
    void vscode.window.showInformationMessage(
      `${started} The session is linked to the pull request.`,
    );
  } else if (linking) {
    void vscode.window.showInformationMessage(started, 'Link this session').then(async (choice) => {
      if (choice) {
        await controller.links.set(snapshot.key, link);
        await controller.persistAndNotify();
      }
    });
  } else {
    void vscode.window.showInformationMessage(started);
  }
  return outcome(true);
}

function reportExtensionStart(
  opened: Extract<NewSessionResult, { via: 'extension' }>,
  subject: string,
  hint: string,
  linking: boolean,
  mode: string,
  folder: string,
): void {
  const later = linking
    ? ' It is linked to this pull request after you send the first message.'
    : '';
  if (opened.promptSeeded) {
    void vscode.window.showInformationMessage(
      `Opened a new Claude Code tab with ${subject} in its input. Review the text and press Enter to send.${hint}${later}`,
    );
  } else if (opened.promptCopied) {
    void vscode.window.showInformationMessage(
      `Opened a new Claude Code tab. ${subject} was copied to the clipboard; paste it (Ctrl+V) into the input.${hint}${later}`,
    );
  } else {
    void vscode.window.showWarningMessage(
      'Opened a new Claude Code tab, but the text could not be placed or copied.',
    );
  }
  if (opened.folderMismatch && mode === 'extension') {
    void vscode.window.showWarningMessage(
      `The Claude Code extension starts sessions in the first workspace folder, not in ${shortenPath(folder, os.homedir())}. ` +
        'Set bitbucketPr.claude.openIn to "terminal" to start the session in the pull request folder.',
    );
  }
}

/** Command: start a new Claude session for a PR (palette, PR context menu, inline button). */
export async function startNewSession(
  controller: Controller,
  launchers: SessionLaunchers,
  log: Logger,
  arg: unknown,
): Promise<void> {
  if (!sessionsAllowed()) {
    return;
  }
  const snapshot = await resolvePr(controller, arg);
  if (snapshot) {
    await runNewSession(controller, launchers, log, { snapshot });
  }
}
