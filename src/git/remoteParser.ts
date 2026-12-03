import type { RepoRef } from '../api/types';

const SLUG = '[A-Za-z0-9][A-Za-z0-9._-]*';
const HTTPS_RE = new RegExp(
  `^https://(?:[^@/\\s]+@)?bitbucket\\.org/(${SLUG})/(${SLUG}?)(?:\\.git)?/?$`,
);
const SCP_RE = new RegExp(`^(?:[^@\\s]+@)?bitbucket\\.org:(${SLUG})/(${SLUG}?)(?:\\.git)?/?$`);
const SSH_RE = new RegExp(
  `^ssh://(?:[^@/\\s]+@)?bitbucket\\.org(?::\\d+)?/(${SLUG})/(${SLUG}?)(?:\\.git)?/?$`,
);

/** Extracts `workspace/repo` from a bitbucket.org git remote URL (https, scp-style or ssh). */
export function parseBitbucketRemote(url: string): RepoRef | undefined {
  const trimmed = url.trim();
  for (const re of [HTTPS_RE, SCP_RE, SSH_RE]) {
    const match = re.exec(trimmed);
    if (match?.[1] && match[2]) {
      return { workspace: match[1], slug: match[2] };
    }
  }
  return undefined;
}

/** A git remote that points at a Bitbucket Cloud repository. */
export interface GitRemote {
  name: string;
  repo: RepoRef;
}

/**
 * Parses the output of `git config --get-regexp ^remote\..*\.url$` (`remote.<name>.url <url>`
 * per line) into the remotes that point at Bitbucket Cloud. Other hosts and unparsable
 * lines are skipped.
 */
export function parseRemoteConfig(output: string): GitRemote[] {
  const remotes: GitRemote[] = [];
  for (const line of output.split('\n')) {
    const [key, url] = line.trim().split(/\s+/);
    const name = key ? /^remote\.(.+)\.url$/.exec(key)?.[1] : undefined;
    const repo = url ? parseBitbucketRemote(url) : undefined;
    if (name && repo) {
      remotes.push({ name, repo });
    }
  }
  return remotes;
}

function sameRepo(a: RepoRef, b: RepoRef): boolean {
  return (
    a.workspace.toLowerCase() === b.workspace.toLowerCase() &&
    a.slug.toLowerCase() === b.slug.toLowerCase()
  );
}

/** The remote that points at `repo`; `origin` wins when several do. Compared case-insensitively. */
export function remoteFor(remotes: readonly GitRemote[], repo: RepoRef): GitRemote | undefined {
  const matching = remotes.filter((remote) => sameRepo(remote.repo, repo));
  return matching.find((remote) => remote.name === 'origin') ?? matching[0];
}
