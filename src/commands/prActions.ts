import * as vscode from 'vscode';
import type { Controller } from '../controller';
import { isBitbucketWebUrl, pullRequestWebUrl } from '../util/url';
import { asNodeArg, resolvePr } from './target';

/** Mark as read: a comment node clears its thread; a PR node clears the PR and all its comments. */
export async function markRead(controller: Controller, arg: unknown): Promise<void> {
  const node = asNodeArg(arg);
  let prKey: string;
  if (node?.prKey && node.commentIds && node.commentIds.length > 0) {
    prKey = node.prKey;
    const before = controller.store.unreadTotal([prKey]);
    controller.store.markCommentsRead(prKey, node.commentIds);
    if (controller.store.unreadTotal([prKey]) === before) {
      return; // already read: avoid a pointless tree refresh on every click
    }
  } else {
    const snapshot = await resolvePr(controller, arg);
    if (!snapshot) {
      return;
    }
    prKey = snapshot.key;
    controller.store.markPrAndCommentsRead(prKey);
  }
  await controller.persistAndNotify();
}

/** Clicking a PR clears only its own "new" marker, not its comments. */
export async function markPrSeen(controller: Controller, arg: unknown): Promise<void> {
  const node = asNodeArg(arg);
  if (node?.prKey && controller.store.isPrUnread(node.prKey)) {
    controller.store.markPrRead(node.prKey);
    await controller.persistAndNotify();
  }
}

export async function markAllRead(controller: Controller): Promise<void> {
  controller.store.markAllRead();
  await controller.persistAndNotify();
}

export async function openInBitbucket(controller: Controller, arg: unknown): Promise<void> {
  const node = asNodeArg(arg);
  let url = node?.htmlUrl;
  if (!isBitbucketWebUrl(url)) {
    const snapshot = await resolvePr(controller, arg);
    if (!snapshot) {
      return;
    }
    url = isBitbucketWebUrl(snapshot.pr.htmlUrl)
      ? snapshot.pr.htmlUrl
      : pullRequestWebUrl(snapshot.repo.workspace, snapshot.repo.slug, snapshot.pr.id);
  }
  await vscode.env.openExternal(vscode.Uri.parse(url, true));
}
