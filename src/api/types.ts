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
  /** Atlassian account id, when the payload has one; fallback for matching users. */
  accountId?: string;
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
