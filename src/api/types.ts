/** Normalized Bitbucket Cloud models. Only the fields the extension uses. */

export interface RepoRef {
  workspace: string;
  slug: string;
}

/** A repository as Bitbucket spells it (canonical `workspace/slug`). */
export interface RepositoryInfo {
  fullName: string;
}

/** A Bitbucket workspace the signed-in user belongs to (identifiers only). */
export interface WorkspaceRef {
  slug: string;
  uuid: string;
}

export interface BitbucketUser {
  uuid: string;
  displayName: string;
  /** Bitbucket `nickname`, when the payload has one (not in the swagger schema; seen in live payloads). */
  nickname?: string;
  /** Atlassian account id, when the payload has one; fallback for matching users. */
  accountId?: string;
}

/** One entry of a PR's `participants[]`: a reviewer, or someone who commented or approved. */
export interface Participant {
  user: BitbucketUser;
  /** `approved === true` or `state === "approved"`. */
  approved: boolean;
  /** `state === "changes_requested"`. */
  changesRequested: boolean;
  /** `role === "REVIEWER"` (the other role is PARTICIPANT: commented or approved without being asked). */
  isReviewer: boolean;
}

export interface PullRequest {
  id: number;
  title: string;
  /** Description text; empty string when the API returned none. */
  description: string;
  state: string;
  draft: boolean;
  author?: BitbucketUser;
  /**
   * Undefined when the payload had no `reviewers` field. Bitbucket documents that list
   * responses omit it (only `GET .../pullrequests/{id}` includes it), so an empty or
   * missing value in a list response must not be read as "no reviewers".
   */
  reviewers?: BitbucketUser[];
  /**
   * Like `reviewers`: only `GET .../pullrequests/{id}` documents it, so undefined (or an
   * empty list) in a list response means "unknown", never "nobody approved".
   */
  participants?: Participant[];
  /** Repository the PR targets, from `destination.repository.full_name`. */
  destinationRepo?: RepoRef;
  sourceBranch: string;
  destinationBranch: string;
  commentCount: number;
  taskCount: number;
  createdOn: string;
  updatedOn: string;
  htmlUrl?: string;
}

export interface InlineAnchor {
  path: string;
  /** Line in the new file (`to`), falling back to the old file (`from`). */
  line?: number;
  /** Bitbucket `inline.to`: the line in the new file. */
  to?: number;
  /** Bitbucket `inline.from`: the line in the old file. */
  from?: number;
}

export interface PullRequestComment {
  id: number;
  parentId?: number;
  createdOn: string;
  updatedOn: string;
  text: string;
  author?: BitbucketUser;
  inline?: InlineAnchor;
  resolved: boolean;
  htmlUrl?: string;
}

export interface Page<T> {
  items: T[];
  /** True when a hard cap stopped pagination before the last page. */
  truncated: boolean;
}

export type CredentialSecret =
  { kind: 'basic'; email: string; token: string } | { kind: 'bearer'; token: string };

export function repoKey(repo: RepoRef): string {
  return `${repo.workspace}/${repo.slug}`;
}

export function pullRequestKey(repo: RepoRef, prId: number): string {
  return `${repoKey(repo)}#${prId}`;
}
