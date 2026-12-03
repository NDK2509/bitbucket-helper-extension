import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { planBranchSwitch } from '../../../src/git/branchSwitch';
import {
  hasCleanTrackedFiles,
  localBranchExists,
  readBitbucketRemotes,
  readCurrentBranch,
  runGitCommands,
} from '../../../src/git/gitCli';

/** Real git against throw-away repositories: the "remote" is a bare repository on disk. */
let root: string;
let remote: string;
let clone: string;

const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: 'pipe',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 't',
      GIT_AUTHOR_EMAIL: 't@example.com',
      GIT_COMMITTER_NAME: 't',
      GIT_COMMITTER_EMAIL: 't@example.com',
    },
  });

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'git-cli-'));
  remote = path.join(root, 'remote.git');
  const seed = path.join(root, 'seed');
  clone = path.join(root, 'clone');
  fs.mkdirSync(remote);
  git(remote, 'init', '--bare', '--initial-branch=main');
  fs.mkdirSync(seed);
  git(seed, 'init', '--initial-branch=main');
  fs.writeFileSync(path.join(seed, 'a.txt'), 'one\n');
  git(seed, 'add', '.');
  git(seed, 'commit', '-m', 'init');
  git(seed, 'remote', 'add', 'origin', remote);
  git(seed, 'push', 'origin', 'main');
  git(seed, 'checkout', '-b', 'feature/x');
  fs.writeFileSync(path.join(seed, 'b.txt'), 'two\n');
  git(seed, 'add', '.');
  git(seed, 'commit', '-m', 'feature');
  git(seed, 'push', 'origin', 'feature/x');
  git(root, 'clone', '--branch', 'main', remote, clone);
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

describe('git helpers', () => {
  it('reads the current branch, detached HEAD and non-repositories', async () => {
    expect(await readCurrentBranch(clone)).toEqual({ kind: 'branch', name: 'main' });
    git(clone, 'checkout', '--detach');
    expect(await readCurrentBranch(clone)).toEqual({ kind: 'detached' });
    expect(await readCurrentBranch(root)).toEqual({ kind: 'unknown' });
  });

  it('reports only tracked changes as unclean', async () => {
    expect(await hasCleanTrackedFiles(clone)).toBe(true);
    fs.writeFileSync(path.join(clone, 'untracked.txt'), 'x');
    expect(await hasCleanTrackedFiles(clone)).toBe(true);
    fs.writeFileSync(path.join(clone, 'a.txt'), 'changed\n');
    expect(await hasCleanTrackedFiles(clone)).toBe(false);
    expect(await hasCleanTrackedFiles(root)).toBeUndefined();
  });

  it('detects local branches and Bitbucket remotes', async () => {
    expect(await localBranchExists(clone, 'main')).toBe(true);
    expect(await localBranchExists(clone, 'feature/x')).toBe(false);
    expect(await readBitbucketRemotes(clone)).toEqual([]); // the remote is a local path
    git(clone, 'remote', 'add', 'bb', 'git@bitbucket.org:acme/widgets.git');
    expect(await readBitbucketRemotes(clone)).toEqual([
      { name: 'bb', repo: { workspace: 'acme', slug: 'widgets' } },
    ]);
  });
});

describe('runGitCommands with a planned switch', () => {
  it('fetches and creates a tracking branch when none exists locally', async () => {
    const plan = planBranchSwitch({
      sourceBranch: 'feature/x',
      remote: 'origin',
      localExists: await localBranchExists(clone, 'feature/x'),
      clean: await hasCleanTrackedFiles(clone),
    });
    expect(plan.offer).toBe(true);
    if (!plan.offer) return;
    expect(await runGitCommands(clone, plan.commands)).toEqual({ ok: true });
    expect(await readCurrentBranch(clone)).toEqual({ kind: 'branch', name: 'feature/x' });
    expect(fs.existsSync(path.join(clone, 'b.txt'))).toBe(true);
  });

  it('checks out an existing local branch', async () => {
    git(clone, 'branch', 'feature/x', 'origin/feature/x');
    const plan = planBranchSwitch({
      sourceBranch: 'feature/x',
      remote: 'origin',
      localExists: true,
      clean: true,
    });
    if (!plan.offer) throw new Error('expected an offer');
    expect(await runGitCommands(clone, plan.commands)).toEqual({ ok: true });
    expect(await readCurrentBranch(clone)).toEqual({ kind: 'branch', name: 'feature/x' });
  });

  it('stops at the failing command and leaves the working tree alone', async () => {
    const plan = planBranchSwitch({
      sourceBranch: 'does/not-exist',
      remote: 'origin',
      localExists: false,
      clean: true,
    });
    if (!plan.offer) throw new Error('expected an offer');
    const result = await runGitCommands(clone, plan.commands);
    expect(result).toMatchObject({ ok: false, command: 'git fetch origin does/not-exist' });
    expect(await readCurrentBranch(clone)).toEqual({ kind: 'branch', name: 'main' });
  });

  it('lets git refuse a checkout that would overwrite an untracked file (no data loss)', async () => {
    fs.writeFileSync(path.join(clone, 'b.txt'), 'precious local data\n');
    const plan = planBranchSwitch({
      sourceBranch: 'feature/x',
      remote: 'origin',
      localExists: false,
      clean: await hasCleanTrackedFiles(clone),
    });
    if (!plan.offer) throw new Error('expected an offer');
    const result = await runGitCommands(clone, plan.commands);
    expect(result.ok).toBe(false);
    expect(fs.readFileSync(path.join(clone, 'b.txt'), 'utf8')).toBe('precious local data\n');
    expect(await readCurrentBranch(clone)).toEqual({ kind: 'branch', name: 'main' });
  });
});
