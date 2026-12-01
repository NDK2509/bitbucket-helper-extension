import * as vscode from 'vscode';
import type { Controller } from '../controller';
import type { PrSnapshot } from '../poll/pollEngine';

/** What a tree node or toast passes to a command. */
export interface NodeArg {
  prKey?: string;
  commentIds?: number[];
  htmlUrl?: string;
  type?: string;
}

export function asNodeArg(value: unknown): NodeArg | undefined {
  return typeof value === 'object' && value !== null ? (value as NodeArg) : undefined;
}

/** The PR a command applies to: the clicked node's PR, or one picked from a list. */
export async function resolvePr(
  controller: Controller,
  arg: unknown,
): Promise<PrSnapshot | undefined> {
  const node = asNodeArg(arg);
  if (node?.prKey) {
    const snapshot = controller.engine.findPr(node.prKey);
    if (snapshot) {
      return snapshot;
    }
  }
  const all = controller.engine.getSnapshots().flatMap((s) => s.prs);
  if (all.length === 0) {
    void vscode.window.showInformationMessage('No pull requests are loaded yet. Try refreshing.');
    return undefined;
  }
  const picked = await vscode.window.showQuickPick(
    all.map((snapshot) => ({
      label: `#${snapshot.pr.id} ${snapshot.pr.title}`,
      description: `${snapshot.repo.workspace}/${snapshot.repo.slug} (${snapshot.role})`,
      snapshot,
    })),
    { placeHolder: 'Select a pull request', matchOnDescription: true },
  );
  return picked?.snapshot;
}
