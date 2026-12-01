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
