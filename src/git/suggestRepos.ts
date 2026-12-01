import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import * as vscode from 'vscode';
import type { RepoRef } from '../api/types';
import { parseBitbucketRemote } from './remoteParser';

const execFileAsync = promisify(execFile);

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
    try {
      const { stdout } = await execFileAsync(
        'git',
        ['-C', folder.uri.fsPath, 'config', '--get-regexp', '^remote\\..*\\.url$'],
        { timeout: 5000 },
      );
      for (const line of stdout.split('\n')) {
        const url = line.trim().split(/\s+/)[1];
        const repo = url ? parseBitbucketRemote(url) : undefined;
        if (repo) {
          found.set(`${repo.workspace}/${repo.slug}`.toLowerCase(), repo);
        }
      }
    } catch {
      // Not a git repository, or git is not installed: no suggestion.
    }
  }
  return [...found.values()];
}
