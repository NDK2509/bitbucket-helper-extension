import type { RepoRef } from '../api/types';
import { remoteFor } from '../git/remoteParser';
import type { GitRemote } from '../git/remoteParser';

export interface FolderRemotes {
  folder: string;
  remotes: GitRemote[];
}

export type FolderSelection =
  | { kind: 'single'; folder: string; remote: GitRemote }
  /** Several or no folder match: the user chooses among `folders` (all folders when none match). */
  | { kind: 'ask'; reason: 'several' | 'none'; folders: string[] };

/**
 * Which workspace folder a new session for a PR in `repo` should start in: the one whose
 * git remote points at the repository. Exactly one match is used without asking; several
 * or none are put to the user.
 */
export function selectFolder(candidates: readonly FolderRemotes[], repo: RepoRef): FolderSelection {
  const matches = candidates.flatMap((candidate) => {
    const remote = remoteFor(candidate.remotes, repo);
    return remote ? [{ folder: candidate.folder, remote }] : [];
  });
  const [only] = matches;
  if (matches.length === 1 && only) {
    return { kind: 'single', folder: only.folder, remote: only.remote };
  }
  return matches.length > 1
    ? { kind: 'ask', reason: 'several', folders: matches.map((m) => m.folder) }
    : { kind: 'ask', reason: 'none', folders: candidates.map((c) => c.folder) };
}
