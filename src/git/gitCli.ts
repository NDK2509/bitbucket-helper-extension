import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { CurrentBranch } from './branchSwitch';
import { parseRemoteConfig } from './remoteParser';
import type { GitRemote } from './remoteParser';

const execFileAsync = promisify(execFile);

const QUICK_TIMEOUT_MS = 5000;
const FETCH_TIMEOUT_MS = 60_000;

/**
 * Runs `git -C <folder> ...` as a program with an argument list (no shell). Credential
 * prompts are disabled so a fetch fails instead of waiting for input that cannot be given.
 * Callers only use this in a trusted workspace: the configuration of an untrusted
 * repository can make git run commands.
 */
async function git(folder: string, args: readonly string[], timeout: number): Promise<string> {
  const { stdout } = await execFileAsync('git', ['-C', folder, ...args], {
    timeout,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' },
    maxBuffer: 1024 * 1024,
  });
  return stdout;
}

/** Bitbucket remotes of a folder; empty when it is not a repository or git is missing. */
export async function readBitbucketRemotes(folder: string): Promise<GitRemote[]> {
  try {
    return parseRemoteConfig(
      await git(folder, ['config', '--get-regexp', '^remote\\..*\\.url$'], QUICK_TIMEOUT_MS),
    );
  } catch {
    return [];
  }
}

export async function readCurrentBranch(folder: string): Promise<CurrentBranch> {
  try {
    const name = (
      await git(folder, ['rev-parse', '--abbrev-ref', 'HEAD'], QUICK_TIMEOUT_MS)
    ).trim();
    if (name === '') {
      return { kind: 'unknown' };
    }
    return name === 'HEAD' ? { kind: 'detached' } : { kind: 'branch', name };
  } catch {
    return { kind: 'unknown' };
  }
}

/**
 * True when no tracked file has uncommitted changes (untracked files are ignored: checkout
 * refuses on its own when one would be overwritten). Undefined when git could not tell.
 */
export async function hasCleanTrackedFiles(folder: string): Promise<boolean | undefined> {
  try {
    return (
      (
        await git(folder, ['status', '--porcelain', '--untracked-files=no'], QUICK_TIMEOUT_MS)
      ).trim() === ''
    );
  } catch {
    return undefined;
  }
}

export async function localBranchExists(folder: string, branch: string): Promise<boolean> {
  try {
    await git(
      folder,
      ['show-ref', '--verify', '--quiet', `refs/heads/${branch}`],
      QUICK_TIMEOUT_MS,
    );
    return true;
  } catch {
    return false;
  }
}

export type CommandRun = { ok: true } | { ok: false; command: string; message: string };

/** Runs the planned commands in order and stops at the first failure. */
export async function runGitCommands(
  folder: string,
  commands: readonly string[][],
): Promise<CommandRun> {
  for (const args of commands) {
    try {
      await git(folder, args, args[0] === 'fetch' ? FETCH_TIMEOUT_MS : QUICK_TIMEOUT_MS);
    } catch (error) {
      const stderr = (error as { stderr?: unknown }).stderr;
      const detail = typeof stderr === 'string' && stderr.trim() !== '' ? stderr : String(error);
      return { ok: false, command: `git ${args.join(' ')}`, message: detail };
    }
  }
  return { ok: true };
}
