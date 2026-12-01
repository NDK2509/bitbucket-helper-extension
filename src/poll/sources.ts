import { isSameUser } from '../api/identity';
import { pullRequestKey, repoKey } from '../api/types';
import type { BitbucketUser, PullRequest, RepoRef, WorkspaceRef } from '../api/types';

export type Role = 'author' | 'reviewer';

/**
 * Where a poll gets PRs from. Every source lists OPEN PRs and tags each with a role;
 * `mergeCandidates` then folds them into one entry per PR.
 */
export type PrSourceSpec =
  /** A repository from `bitbucketPr.repositories`: unfiltered open-PR list, classified client-side. */
  | { kind: 'repo'; scope: string; repo: RepoRef }
  /** `GET /workspaces/{ws}/pullrequests/{me}`: every open PR I authored in one workspace. */
  | { kind: 'workspaceAuthored'; scope: string; workspace: WorkspaceRef };

export function repoSourceSpec(repo: RepoRef): PrSourceSpec {
  return { kind: 'repo', scope: repoKey(repo), repo };
}

/** The scope is also the baseline key in the state store; the prefix cannot clash with `ws/repo`. */
export function workspaceAuthoredSourceSpec(workspace: WorkspaceRef): PrSourceSpec {
  return {
    kind: 'workspaceAuthored',
    scope: `workspace:${workspace.slug.toLowerCase()}`,
    workspace,
  };
}

/**
 * `needsLookup`: the list payload cannot tell whether I am a reviewer (see
 * `classifyFromList`); the engine resolves it with a per-PR lookup.
 */
export type CandidateRole = Role | 'needsLookup';

export interface Candidate {
  repo: RepoRef;
  pr: PullRequest;
  role: CandidateRole;
  scope: string;
}

export interface MergedPr {
  key: string;
  repo: RepoRef;
  pr: PullRequest;
  role: CandidateRole;
  /** Every scope that listed this PR. */
  scopes: string[];
}

/**
 * Role of a PR seen in a repository list, or undefined when it is not mine.
 * Bitbucket documents that list responses omit `reviewers`, so a missing or empty list
 * proves nothing: only a non-empty list is authoritative. Otherwise the answer is
 * `needsLookup`.
 */
export function classifyFromList(pr: PullRequest, me: BitbucketUser): CandidateRole | undefined {
  if (pr.author && isSameUser(pr.author, me)) {
    return 'author';
  }
  if (pr.reviewers && pr.reviewers.length > 0) {
    return pr.reviewers.some((r) => isSameUser(r, me)) ? 'reviewer' : undefined;
  }
  return 'needsLookup';
}

const RANK: Record<CandidateRole, number> = { author: 3, reviewer: 2, needsLookup: 1 };

/**
 * One entry per PR, however many sources list it (US-053). Role precedence is
 * author > reviewer > needsLookup. The first candidate wins the repo spelling and payload,
 * so list explicit repositories first: their user-typed spelling keeps matching the state
 * stored by earlier versions. Keys compare case-insensitively.
 */
export function mergeCandidates(candidates: Candidate[]): MergedPr[] {
  const merged = new Map<string, MergedPr>();
  for (const candidate of candidates) {
    const id = pullRequestKey(candidate.repo, candidate.pr.id).toLowerCase();
    const existing = merged.get(id);
    if (!existing) {
      merged.set(id, {
        key: pullRequestKey(candidate.repo, candidate.pr.id),
        repo: candidate.repo,
        pr: candidate.pr,
        role: candidate.role,
        scopes: [candidate.scope],
      });
      continue;
    }
    if (RANK[candidate.role] > RANK[existing.role]) {
      existing.role = candidate.role;
    }
    if (!existing.scopes.includes(candidate.scope)) {
      existing.scopes.push(candidate.scope);
    }
  }
  return [...merged.values()];
}
