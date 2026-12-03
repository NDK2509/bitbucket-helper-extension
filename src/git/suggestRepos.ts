import * as vscode from 'vscode';
import type { RepoRef } from '../api/types';
import { readBitbucketRemotes } from './gitCli';

/**
 * Bitbucket repositories referenced by the git remotes of the open workspace folders.
 * Runs `git config` (no shell, 5 s timeout) and only in a trusted workspace, because
 * git configuration of an untrusted repository can execute commands.
 */
export async function suggestRepositoriesFromWorkspace(): Promise<RepoRef[]> {
  if (!vscode.workspace.isTrusted) {
    return [];
  }
  const found = new Map<string, RepoRef>();
  for (const folder of vscode.workspace.workspaceFolders ?? []) {
    if (folder.uri.scheme !== 'file') {
      continue;
    }
    for (const { repo } of await readBitbucketRemotes(folder.uri.fsPath)) {
      found.set(`${repo.workspace}/${repo.slug}`.toLowerCase(), repo);
    }
  }
  return [...found.values()];
}
