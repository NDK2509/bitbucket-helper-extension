/**
 * Pure decisions about moving a checkout to a pull request's source branch. Nothing here
 * runs git: it only judges names and states and builds argument lists (never shell text).
 * The caller runs them after an explicit modal confirmation.
 */

/** Where HEAD is: on a named branch, detached, or not known (not a repository, git failed). */
export type CurrentBranch =
  { kind: 'branch'; name: string } | { kind: 'detached' } | { kind: 'unknown' };

export type BranchAssessment = 'matches' | 'differs' | 'unknown';

/** Conservative subset of valid branch names; anything else is never handed to git. */
const SAFE_BRANCH = /^[A-Za-z0-9_][A-Za-z0-9._/@+-]*$/;
const SAFE_REMOTE = /^[A-Za-z0-9_][A-Za-z0-9._-]*$/;

export function isSafeBranchName(name: string): boolean {
  return (
    name.length <= 200 &&
    SAFE_BRANCH.test(name) &&
    !name.includes('..') &&
    !name.includes('//') &&
    !name.endsWith('/') &&
    !name.endsWith('.') &&
    !name.endsWith('.lock') &&
    !name.includes('/.') &&
    !name.includes('@{')
  );
}

export function isSafeRemoteName(name: string): boolean {
  return name.length <= 100 && SAFE_REMOTE.test(name);
}

export function assessBranch(current: CurrentBranch, sourceBranch: string): BranchAssessment {
  if (current.kind === 'unknown') {
    return 'unknown';
  }
  return current.kind === 'branch' && current.name === sourceBranch ? 'matches' : 'differs';
}

export interface SwitchFacts {
  sourceBranch: string;
  /** Remote that points at the PR's repository, when one was found. */
  remote: string | undefined;
  /** A local branch with the source branch's name exists. */
  localExists: boolean;
  /** No tracked file has uncommitted changes; undefined when that could not be determined. */
  clean: boolean | undefined;
}

export type SwitchPlan =
  | {
      offer: true;
      /** Argument lists for `git`, run in order; the later ones only after the earlier succeed. */
      commands: string[][];
    }
  | {
      offer: false;
      reason: 'unsafe-branch-name' | 'no-remote' | 'unsafe-remote-name' | 'dirty' | 'unknown-state';
    };

/**
 * Offers `git fetch <remote> <branch>` followed by a plain checkout (`-b ... --track` when no
 * local branch exists yet). No force flags, no reset, no stash, and the tree must be clean
 * first, so the worst case is that git itself refuses.
 */
export function planBranchSwitch(facts: SwitchFacts): SwitchPlan {
  const { sourceBranch, remote } = facts;
  if (!isSafeBranchName(sourceBranch)) {
    return { offer: false, reason: 'unsafe-branch-name' };
  }
  if (!remote) {
    return { offer: false, reason: 'no-remote' };
  }
  if (!isSafeRemoteName(remote)) {
    return { offer: false, reason: 'unsafe-remote-name' };
  }
  if (facts.clean === undefined) {
    return { offer: false, reason: 'unknown-state' };
  }
  if (!facts.clean) {
    return { offer: false, reason: 'dirty' };
  }
  return {
    offer: true,
    commands: [
      ['fetch', remote, sourceBranch],
      facts.localExists
        ? ['checkout', sourceBranch, '--']
        : ['checkout', '-b', sourceBranch, '--track', `${remote}/${sourceBranch}`],
    ],
  };
}

/** The commands as the user would type them, for the confirmation text. */
export function describeCommands(commands: readonly string[][]): string {
  return commands.map((args) => `git ${args.join(' ')}`).join('\n');
}

export function describeCurrentBranch(current: CurrentBranch): string {
  switch (current.kind) {
    case 'branch':
      return `"${current.name}"`;
    case 'detached':
      return 'a detached HEAD';
    case 'unknown':
      return 'an unknown branch';
  }
}

const NOT_OFFERED: Record<Extract<SwitchPlan, { offer: false }>['reason'], string> = {
  'unsafe-branch-name': 'the branch name has unusual characters',
  'no-remote': 'no git remote of this folder points at the pull request repository',
  'unsafe-remote-name': 'the remote name has unusual characters',
  dirty: 'tracked files have uncommitted changes',
  'unknown-state': 'the state of the working tree could not be read',
};

export function whyNoSwitch(reason: Extract<SwitchPlan, { offer: false }>['reason']): string {
  return NOT_OFFERED[reason];
}
