import * as vscode from 'vscode';
import type { Controller } from '../controller';
import type { PrSnapshot } from '../poll/pollEngine';
import { buildThreads } from '../poll/threads';
import type { CommentThread } from '../poll/threads';
import { attachedThreads, unresolvedThreads } from '../session/attachments';
import { resolveSessionLink } from '../session/link';
import { buildPrompt } from '../session/prompt';
import type { BuiltPrompt } from '../session/prompt';
import type { Logger } from '../util/logger';
import { oneLine } from '../util/text';
import { runNewSession } from './newSession';
import { LINK_EXISTING, START_NEW, launchClaudeSession, pickAndLinkSession } from './session';
import type { SessionLaunchers } from './session';
import { promptPr, sessionsAllowed } from './sessionSupport';
import { asNodeArg, resolvePr } from './target';

/** The thread a comment node stands for: its root comment id, which is what attachments store. */
function threadRootOf(arg: unknown): { prKey: string; rootId: number } | undefined {
  const node = asNodeArg(arg);
  const rootId = node?.type === 'thread' ? node.commentIds?.[0] : undefined;
  return node?.prKey !== undefined && rootId !== undefined
    ? { prKey: node.prKey, rootId }
    : undefined;
}

function threadDescription(thread: CommentThread): string {
  const { inline } = thread.root;
  const where = inline
    ? `${oneLine(inline.path, 80)}${inline.line !== undefined ? `:${inline.line}` : ''}`
    : 'General';
  return thread.resolved ? `${where} (resolved)` : where;
}

/**
 * Command palette path: pick any of the PR's threads in one multi-select list. The attached
 * ones start ticked; confirming attaches the ticked and detaches the unticked.
 */
async function chooseAttachments(controller: Controller, snapshot: PrSnapshot): Promise<void> {
  const threads = buildThreads(snapshot.comments);
  if (threads.length === 0) {
    void vscode.window.showInformationMessage(`PR #${snapshot.pr.id} has no comments.`);
    return;
  }
  const items = threads.map((thread) => ({
    label: `${oneLine(thread.root.author?.displayName ?? 'unknown', 40)}: ${oneLine(thread.root.text, 80)}`,
    description: threadDescription(thread),
    detail: thread.replies.length > 0 ? `${thread.replies.length} repl(ies)` : undefined,
    picked: controller.attachments.has(snapshot.key, thread.root.id),
    rootId: thread.root.id,
  }));
  const picked = await vscode.window.showQuickPick(items, {
    canPickMany: true,
    title: `Attach comments of PR #${snapshot.pr.id} to Claude`,
    placeHolder: 'Tick the comments to send to Claude together',
    matchOnDescription: true,
  });
  if (!picked) {
    return;
  }
  const keep = new Set(picked.map((p) => p.rootId));
  await controller.attachments.attach(snapshot.key, keep);
  await controller.attachments.detach(
    snapshot.key,
    items.map((i) => i.rootId).filter((id) => !keep.has(id)),
  );
  await controller.persistAndNotify();
}

/** Attaches the clicked thread; from the palette (no thread given) opens the multi-select list. */
export async function attachComment(controller: Controller, arg: unknown): Promise<void> {
  const target = threadRootOf(arg);
  if (target) {
    await controller.attachments.attach(target.prKey, [target.rootId]);
    await controller.persistAndNotify();
    return;
  }
  const snapshot = await resolvePr(controller, arg);
  if (snapshot) {
    await chooseAttachments(controller, snapshot);
  }
}

export async function detachComment(controller: Controller, arg: unknown): Promise<void> {
  const target = threadRootOf(arg);
  if (!target) {
    return;
  }
  await controller.attachments.detach(target.prKey, [target.rootId]);
  await controller.persistAndNotify();
}

export async function attachAllUnresolved(controller: Controller, arg: unknown): Promise<void> {
  const snapshot = await resolvePr(controller, arg);
  if (!snapshot) {
    return;
  }
  const open = unresolvedThreads(buildThreads(snapshot.comments));
  if (open.length === 0) {
    void vscode.window.showInformationMessage(`PR #${snapshot.pr.id} has no unresolved comments.`);
    return;
  }
  const added = await controller.attachments.attach(
    snapshot.key,
    open.map((t) => t.root.id),
  );
  await controller.persistAndNotify();
  void vscode.window.showInformationMessage(
    `Attached ${added} unresolved comment(s) to PR #${snapshot.pr.id} (${controller.attachments.count(snapshot.key)} attached in total).` +
      (snapshot.commentsTruncated ? ' Only the comments loaded so far were considered.' : ''),
  );
}

export async function clearAttachments(controller: Controller, arg: unknown): Promise<void> {
  const snapshot = await resolvePr(controller, arg);
  if (!snapshot) {
    return;
  }
  const count = controller.attachments.count(snapshot.key);
  await controller.attachments.clear(snapshot.key);
  await controller.persistAndNotify();
  void vscode.window.showInformationMessage(
    count > 0
      ? `Cleared ${count} attached comment(s) of PR #${snapshot.pr.id}.`
      : `No comments are attached to PR #${snapshot.pr.id}.`,
  );
}

interface HandOver {
  threads: CommentThread[];
  scope: 'selected' | 'unresolved';
}

/**
 * The threads a command hands to Claude: the attached ones, or, when nothing is attached
 * and the user agrees, all unresolved ones. Undefined when there is nothing to hand over or
 * the user declines.
 */
async function chooseThreadsToHandOver(
  controller: Controller,
  snapshot: PrSnapshot,
  verb: 'Send' | 'Copy',
): Promise<HandOver | undefined> {
  const threads = buildThreads(snapshot.comments);
  const attached = attachedThreads(threads, controller.attachments.ids(snapshot.key));
  if (attached.length > 0) {
    return { threads: attached, scope: 'selected' };
  }
  const open = unresolvedThreads(threads);
  if (open.length === 0) {
    void vscode.window.showInformationMessage(
      `Nothing is attached to PR #${snapshot.pr.id} and it has no unresolved comments.`,
    );
    return undefined;
  }
  const answer = await vscode.window.showInformationMessage(
    `No comments are attached to PR #${snapshot.pr.id}. ${verb} all ${open.length} unresolved thread(s)${verb === 'Send' ? ' to Claude' : ''} instead?`,
    `${verb} all unresolved`,
  );
  return answer ? { threads: open, scope: 'unresolved' } : undefined;
}

function warnOmitted(prompt: BuiltPrompt, scope: HandOver['scope']): void {
  if (prompt.omittedThreads > 0) {
    void vscode.window.showWarningMessage(
      `${prompt.omittedThreads} comment(s) did not fit into bitbucketPr.claude.seedMaxChars and were left out of the text (the text lists them).` +
        (scope === 'selected' ? ' They stay attached.' : ''),
    );
  }
}

function warnFirstThreadTooLarge(seedMaxChars: number): void {
  void vscode.window.showWarningMessage(
    `The first comment alone is larger than bitbucketPr.claude.seedMaxChars (${seedMaxChars}). Raise the limit to send it.`,
  );
}

/**
 * Copies the prompt for the attached comments (or all unresolved ones) to the clipboard so
 * it can be pasted into any Claude Code input by hand. Needs no session and sends nothing.
 */
export async function copyAttachedPrompt(controller: Controller, arg: unknown): Promise<void> {
  const snapshot = await resolvePr(controller, arg);
  if (!snapshot) {
    return;
  }
  const chosen = await chooseThreadsToHandOver(controller, snapshot, 'Copy');
  if (!chosen) {
    return;
  }
  const { seedMaxChars } = controller.currentSettings().claude;
  const prompt = buildPrompt(promptPr(snapshot), chosen.threads, seedMaxChars, chosen.scope);
  if (prompt.includedThreads === 0) {
    warnFirstThreadTooLarge(seedMaxChars);
    return;
  }
  await vscode.env.clipboard.writeText(prompt.text);
  void vscode.window.showInformationMessage(
    `Copied the prompt for ${prompt.includedThreads} ${chosen.scope === 'selected' ? 'attached comment(s)' : 'unresolved thread(s)'} of PR #${snapshot.pr.id}. ` +
      'Paste (Ctrl+V) into the Claude input; nothing was sent.',
  );
  warnOmitted(prompt, chosen.scope);
}

/**
 * Opens the PR's Claude session with all attached comments in one prompt, so Claude fixes
 * them together. Nothing attached: offers all unresolved comments instead. A PR without a
 * linked session goes through the Link flow first. The text is placed, never submitted.
 * Attachments are cleared afterwards (`bitbucketPr.claude.clearAttachmentsAfterSend`) only
 * when delivery is known; when the session was already open they are kept and the notice
 * offers to clear them.
 */
export async function sendAttachedToClaude(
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
  const chosen = await chooseThreadsToHandOver(controller, snapshot, 'Send');
  if (!chosen) {
    return;
  }

  const settings = controller.currentSettings().claude;
  let link = resolveSessionLink(controller.links.get(snapshot.key), snapshot.pr.description);
  if (!link) {
    const choice = await vscode.window.showInformationMessage(
      `No Claude Code session is linked to PR #${snapshot.pr.id}.`,
      LINK_EXISTING,
      START_NEW,
    );
    if (choice === START_NEW) {
      const started = await runNewSession(controller, launchers, log, {
        snapshot,
        handOver: chosen,
      });
      if (started?.delivered && chosen.scope === 'selected' && settings.clearAttachmentsAfterSend) {
        await controller.attachments.detach(snapshot.key, started.includedRootIds);
        await controller.persistAndNotify();
      }
      return;
    }
    if (choice !== LINK_EXISTING) {
      return;
    }
    if ((await pickAndLinkSession(controller, log, snapshot, false, false)) === 'cancelled') {
      return;
    }
    link = resolveSessionLink(controller.links.get(snapshot.key), snapshot.pr.description);
    if (!link) {
      return;
    }
  }

  const prompt = buildPrompt(
    promptPr(snapshot),
    chosen.threads,
    settings.seedMaxChars,
    chosen.scope,
  );
  if (prompt.includedThreads === 0) {
    warnFirstThreadTooLarge(settings.seedMaxChars);
    return;
  }

  const detachSent = async (): Promise<void> => {
    await controller.attachments.detach(snapshot.key, prompt.includedRootIds);
    await controller.persistAndNotify();
  };
  const outcome = await launchClaudeSession(controller, launchers, log, {
    snapshot,
    link,
    prompt,
    // "none" would resume the session without the comments, which defeats the command.
    seedMode: settings.seedMode === 'none' ? 'clipboard' : settings.seedMode,
    subject: `${prompt.includedThreads} ${chosen.scope === 'selected' ? 'attached comment(s)' : 'unresolved thread(s)'}`,
    copyWhenNotTyped: true,
    ...(chosen.scope === 'selected' ? { onClearRequested: detachSent } : {}),
  });

  warnOmitted(prompt, chosen.scope);
  if (
    outcome === 'delivered' &&
    chosen.scope === 'selected' &&
    settings.clearAttachmentsAfterSend
  ) {
    await detachSent();
  }
}
