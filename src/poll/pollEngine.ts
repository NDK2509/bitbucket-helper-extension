import { isApiError } from '../api/errors';
import { isSameUser } from '../api/identity';
import { repoKey } from '../api/types';
import type { BitbucketUser, Page, PullRequest, PullRequestComment, RepoRef } from '../api/types';
import type { WorkspaceDirectory } from '../discovery/workspaceDirectory';
import { filterWorkspaces } from '../discovery/workspaceFilter';
import type { StateStore } from '../state/stateStore';
import type { NewActivity, ObservedPr } from '../state/types';
import type { Logger } from '../util/logger';
import {
  classifyFromList,
  mergeCandidates,
  repoSourceSpec,
  workspaceAuthoredSourceSpec,
} from './sources';
import type { Candidate, MergedPr, PrSourceSpec, Role } from './sources';

export type { Role } from './sources';

/** The subset of BitbucketClient the engine needs (lets tests pass a fake). */
export interface PollSource {
  getCurrentUser(signal?: AbortSignal): Promise<BitbucketUser>;
  listOpenPullRequests(repo: RepoRef, signal?: AbortSignal): Promise<Page<PullRequest>>;
  listAuthoredPullRequests(
    workspace: string,
    userUuid: string,
    signal?: AbortSignal,
  ): Promise<Page<PullRequest>>;
  getPullRequest(
    repo: RepoRef,
    prId: number,
    signal?: AbortSignal,
  ): Promise<PullRequest | undefined>;
  listComments(
    repo: RepoRef,
    prId: number,
    signal?: AbortSignal,
  ): Promise<Page<PullRequestComment>>;
  readonly lastRateLimit: { nearLimit: boolean };
}

export interface DiscoveryConfig {
  /** Mode `auto` or `both`. When false no discovery request is ever made. */
  enabled: boolean;
  /** Empty means all of my workspaces. */
  includeWorkspaces: string[];
  excludeWorkspaces: string[];
  /** Lifetime of the cached workspace list. */
  workspaceListTtlHours: number;
}

export interface PollConfig {
  /** Explicit repositories to poll (empty in mode `auto`). */
  repositories: RepoRef[];
  includeRoles: Role[];
  discovery: DiscoveryConfig;
}

export interface PrSnapshot {
  key: string;
  repo: RepoRef;
  pr: PullRequest;
  role: Role;
  comments: PullRequestComment[];
  /** More comments exist on Bitbucket than were fetched. */
  commentsTruncated: boolean;
}

export interface RepoSnapshot {
  repo: RepoRef;
  prs: PrSnapshot[];
  fetchedAt?: Date;
  /** Set when the last poll of this repository failed; `prs` then holds the last known data. */
  error?: SourceError;
}

/** Why a source could not be listed. `message` is the client's own safe text (no secrets). */
export interface SourceError {
  kind: SourceErrorKind;
  message: string;
  /** HTTP status, when the failure was an HTTP answer. */
  status?: number;
}

/**
 * What one source returned in the last poll, for logs, the tree and diagnostics.
 * `asAuthor + asReviewer + needsLookup + filteredOut === listed` for repository sources.
 */
export interface SourceReport {
  scope: string;
  kind: PrSourceSpec['kind'];
  outcome: 'ok' | SourceErrorKind;
  httpStatus?: number;
  message?: string;
  /** Open PRs the API returned (first pages up to the cap). */
  listed: number;
  /** I am the author. */
  asAuthor: number;
  /** The list payload itself named me as a reviewer. */
  asReviewer: number;
  /** The list payload could not tell; settled by a per-PR lookup. */
  needsLookup: number;
  /** Not mine, or a role excluded by `includeRoles`. */
  filteredOut: number;
  /** Per-PR lookups made in this poll for PRs first listed by this source. */
  lookups: number;
  lookupFailures: number;
}

/**
 * `unexpected` (an unexpected status or payload) is only tolerated for workspace queries,
 * whose behaviour is unverified against the live API: a bad discovery answer must not
 * stop the explicit repositories from being polled.
 */
export type SourceErrorKind = 'notFound' | 'forbidden' | 'unexpected';

export type DiscoveryStatus =
  | { state: 'off'; reason: 'disabled' | 'noAuthorRole' }
  /** `GET /user/workspaces` answered 403 (token lacks `read:workspace:bitbucket`). */
  | { state: 'unavailable'; reason: 'missingScope' }
  | {
      state: 'active';
      /** Workspaces the account belongs to, before include/exclude filtering. */
      workspaceCount: number;
      /** Workspaces actually queried. */
      queriedCount: number;
      workspaceErrors: ({ slug: string } & SourceError)[];
    };

export interface PollResult {
  activity: NewActivity;
  nearLimit: boolean;
  signedInAs: BitbucketUser;
}

/** A failed reviewer lookup is retried after this long, even if the PR did not change. */
export const REVIEWER_LOOKUP_RETRY_MS = 5 * 60_000;

/**
 * At most this many per-PR lookups (for the reviewer role) are made in one poll; the
 * rest wait for the next poll. Results are cached until the PR's `updated_on` moves.
 */
export const MAX_REVIEWER_LOOKUPS_PER_POLL = 25;

interface SourceResult {
  spec: PrSourceSpec;
  candidates: Candidate[];
  fetchedAt?: Date;
  error?: SourceError;
  report: SourceReport;
}

/** `known`: Bitbucket answered; `failed`: the lookup did not give an answer (retried later). */
type ReviewerCacheEntry =
  | { state: 'known'; updatedOn: string; isReviewer: boolean }
  | { state: 'failed'; updatedOn: string; retryAt: number };

interface LookupTally {
  made: number;
  cached: number;
  asReviewer: number;
  notReviewer: number;
  failed: number;
  /** Waiting: over the cap, or a failed lookup not yet due for a retry. */
  deferred: number;
}

/**
 * One poll cycle. Sources (explicit repositories, and, with discovery, one authored-PR
 * query per workspace) each list OPEN PRs; the results are merged into one entry per PR
 * (role precedence author > reviewer), comments are refetched only for PRs whose
 * `updated_on` or `comment_count` changed (or that were never fetched in this session),
 * and the outcome is folded into the state store.
 *
 * Fatal errors (auth, rate limit, network, 5xx, timeout) propagate to the scheduler.
 * A 404/403 on one source is recorded on that source and polling continues.
 */
export class PollEngine {
  private snapshots: RepoSnapshot[] = [];
  private results = new Map<string, SourceResult>();
  private prCache = new Map<string, PrSnapshot>();
  /** Reviewer-role answers from per-PR lookups, valid while `updatedOn` is unchanged. */
  private reviewerCache = new Map<string, ReviewerCacheEntry>();
  private reviewerChecksPending = 0;
  private reports: SourceReport[] = [];
  private discovery: DiscoveryStatus = { state: 'off', reason: 'disabled' };
  private discoveryBlocked = false;
  private hasCompletedPoll = false;

  constructor(
    private readonly source: PollSource,
    private readonly store: StateStore,
    private readonly getConfig: () => PollConfig,
    private readonly log: Logger,
    private readonly directory: WorkspaceDirectory,
    private readonly now: () => Date = () => new Date(),
  ) {}

  get polledOnce(): boolean {
    return this.hasCompletedPoll;
  }

  getSnapshots(): RepoSnapshot[] {
    return this.snapshots;
  }

  /** What each source returned in the last poll. */
  getSourceReports(): SourceReport[] {
    return this.reports;
  }

  getDiscoveryStatus(): DiscoveryStatus {
    return this.discovery;
  }

  /**
   * Open PRs whose reviewer role could not be determined yet. Bitbucket list responses
   * omit `reviewers`, so each such PR needs a per-PR lookup (capped per poll); they are
   * not shown until checked.
   */
  get unresolvedReviewerChecks(): number {
    return this.reviewerChecksPending;
  }

  findPr(key: string): PrSnapshot | undefined {
    for (const snapshot of this.snapshots) {
      const found = snapshot.prs.find((p) => p.key === key);
      if (found) {
        return found;
      }
    }
    return undefined;
  }

  /** Forget cached data, e.g. after sign-out. State (read flags) is kept. */
  async clearSnapshots(): Promise<void> {
    this.snapshots = [];
    this.results.clear();
    this.prCache.clear();
    this.reviewerCache.clear();
    this.reviewerChecksPending = 0;
    this.reports = [];
    this.discovery = { state: 'off', reason: 'disabled' };
    this.discoveryBlocked = false;
    this.hasCompletedPoll = false;
    await this.directory.clear();
  }

  /**
   * Re-probe discovery on the next poll (after a settings change or when the user
   * retries). `refreshWorkspaces` also drops the cached workspace list (rescan).
   */
  async resetDiscovery(refreshWorkspaces: boolean): Promise<void> {
    this.discoveryBlocked = false;
    if (refreshWorkspaces) {
      await this.directory.clear();
    }
  }

  async pollOnce(signal?: AbortSignal): Promise<PollResult> {
    const startedAt = Date.now();
    const config = this.getConfig();
    const me = await this.resolveIdentity(signal);
    let requests = 1;

    const plan = await this.planSources(config, me, signal);
    requests += plan.requests;

    const results = new Map<string, SourceResult>();
    for (const spec of plan.specs) {
      try {
        results.set(spec.scope, await this.fetchSource(spec, me, config, signal));
        requests += 1; // first page; follow-up pages are not counted
      } catch (error) {
        const sourceError = toSourceError(spec, error);
        if (sourceError) {
          const previous = this.results.get(spec.scope);
          results.set(spec.scope, {
            spec,
            candidates: previous?.candidates ?? [],
            ...(previous?.fetchedAt ? { fetchedAt: previous.fetchedAt } : {}),
            error: sourceError,
            report: failedReport(spec, sourceError),
          });
          this.log.warn(
            `Source ${spec.scope} failed: ${sourceError.kind}` +
              `${sourceError.status !== undefined ? ` (HTTP ${sourceError.status})` : ''}: ` +
              sourceError.message,
          );
          continue;
        }
        throw error;
      }
    }

    const merged = mergeCandidates(
      plan.specs.flatMap((spec) => results.get(spec.scope)?.candidates ?? []),
    );
    const reports = new Map([...results.values()].map((r) => [r.spec.scope, r.report]));
    const resolved = await this.resolveRoles(merged, me, config, reports, signal);
    requests += resolved.tally.made;
    this.logReports(plan.specs, reports);

    const { prs, observed, commentRequests } = await this.loadComments(resolved.prs, signal);
    requests += commentRequests;

    const visited = [...results.values()].filter((r) => !r.error).map((r) => r.spec.scope);
    const activity = this.store.recordPoll(visited, observed, this.now());

    this.results = results;
    this.reports = plan.specs.flatMap((spec) => {
      const report = reports.get(spec.scope);
      return report ? [report] : [];
    });
    this.prCache = new Map(prs.map((p) => [p.key, p]));
    this.snapshots = this.buildSnapshots(plan.specs, results, prs);
    this.discovery = this.withWorkspaceErrors(plan.discovery, results);
    await this.store.flush();
    this.hasCompletedPoll = true;
    this.log.info(
      `Poll finished: ${plan.specs.length} source(s), ${prs.length} PR(s), ~${requests} request(s), ` +
        `${activity.newPrs.length} new PR(s), ${activity.newComments.length} new comment(s), ` +
        `${this.reviewerChecksPending} reviewer check(s) pending, ` +
        `${this.reports.filter((r) => r.outcome !== 'ok').length} source error(s), ` +
        `${Date.now() - startedAt} ms`,
    );
    this.log.info(describeLookups(resolved.tally));
    return { activity, nearLimit: this.source.lastRateLimit.nearLimit, signedInAs: me };
  }

  private async resolveIdentity(signal?: AbortSignal): Promise<BitbucketUser> {
    const known = this.store.identity;
    if (known) {
      return known;
    }
    const user = await this.source.getCurrentUser(signal);
    this.store.setIdentity(user);
    return user;
  }

  /** Explicit repositories first (their spelling wins in the merge), then workspaces. */
  private async planSources(
    config: PollConfig,
    me: BitbucketUser,
    signal?: AbortSignal,
  ): Promise<{ specs: PrSourceSpec[]; requests: number; discovery: DiscoveryStatus }> {
    const specs = config.repositories.map(repoSourceSpec);
    const { discovery } = config;
    if (!discovery.enabled) {
      return { specs, requests: 0, discovery: { state: 'off', reason: 'disabled' } };
    }
    if (!config.includeRoles.includes('author')) {
      // Only authored PRs are discovered so far; without that role there is nothing to ask.
      return { specs, requests: 0, discovery: { state: 'off', reason: 'noAuthorRole' } };
    }
    if (this.discoveryBlocked) {
      return { specs, requests: 0, discovery: { state: 'unavailable', reason: 'missingScope' } };
    }

    const listing = await this.directory.list(me.uuid, discovery.workspaceListTtlHours, signal);
    if (listing.status === 'forbidden') {
      this.discoveryBlocked = true;
      this.log.warn('Listing workspaces was denied (403); discovery is limited to explicit repos.');
      return { specs, requests: 1, discovery: { state: 'unavailable', reason: 'missingScope' } };
    }
    const queried = filterWorkspaces(listing.workspaces, {
      include: discovery.includeWorkspaces,
      exclude: discovery.excludeWorkspaces,
    });
    specs.push(...queried.map(workspaceAuthoredSourceSpec));
    return {
      specs,
      requests: listing.fromCache ? 0 : 1,
      discovery: {
        state: 'active',
        workspaceCount: listing.workspaces.length,
        queriedCount: queried.length,
        workspaceErrors: [],
      },
    };
  }

  private withWorkspaceErrors(
    status: DiscoveryStatus,
    results: Map<string, SourceResult>,
  ): DiscoveryStatus {
    if (status.state !== 'active') {
      return status;
    }
    const workspaceErrors = [...results.values()].flatMap((r) =>
      r.spec.kind === 'workspaceAuthored' && r.error
        ? [{ slug: r.spec.workspace.slug, ...r.error }]
        : [],
    );
    return { ...status, workspaceErrors };
  }

  private async fetchSource(
    spec: PrSourceSpec,
    me: BitbucketUser,
    config: PollConfig,
    signal?: AbortSignal,
  ): Promise<SourceResult> {
    const fetchedAt = this.now();
    const candidates: Candidate[] = [];
    const report = okReport(spec);

    if (spec.kind === 'repo') {
      const page = await this.source.listOpenPullRequests(spec.repo, signal);
      report.listed = page.items.length;
      if (page.truncated) {
        this.log.warn(`Repository ${spec.scope} has more open PRs than the fetch cap.`);
      }
      for (const pr of page.items) {
        const role = classifyFromList(pr, me);
        const wanted =
          role !== undefined &&
          (role === 'needsLookup' ? wantsReviewer(config) : config.includeRoles.includes(role));
        if (!wanted) {
          report.filteredOut += 1;
          continue;
        }
        if (role === 'author') {
          report.asAuthor += 1;
        } else if (role === 'reviewer') {
          report.asReviewer += 1;
        } else {
          report.needsLookup += 1;
        }
        candidates.push({ repo: spec.repo, pr, role, scope: spec.scope });
      }
    } else {
      const page = await this.source.listAuthoredPullRequests(spec.workspace.slug, me.uuid, signal);
      report.listed = page.items.length;
      if (page.truncated) {
        this.log.warn(
          `Workspace ${spec.workspace.slug} has more open authored PRs than the fetch cap.`,
        );
      }
      let withoutRepo = 0;
      for (const pr of page.items) {
        if (pr.destinationRepo) {
          report.asAuthor += 1;
          candidates.push({ repo: pr.destinationRepo, pr, role: 'author', scope: spec.scope });
        } else {
          withoutRepo += 1;
          report.filteredOut += 1;
        }
      }
      if (withoutRepo > 0) {
        this.log.warn(`Workspace ${spec.workspace.slug}: ${withoutRepo} PR(s) had no repository.`);
      }
    }
    return { spec, candidates, fetchedAt, report };
  }

  /**
   * Settles `needsLookup` PRs with `GET .../pullrequests/{id}` (the only payload that
   * carries `reviewers`), at most MAX_REVIEWER_LOOKUPS_PER_POLL per poll. An answer is
   * cached per `updated_on`; a lookup that gave no answer is retried after
   * REVIEWER_LOOKUP_RETRY_MS instead of being remembered as "not a reviewer". Returns the
   * PRs whose role is known and wanted.
   */
  private async resolveRoles(
    merged: MergedPr[],
    me: BitbucketUser,
    config: PollConfig,
    reports: Map<string, SourceReport>,
    signal?: AbortSignal,
  ): Promise<{ prs: (MergedPr & { role: Role })[]; tally: LookupTally }> {
    const prs: (MergedPr & { role: Role })[] = [];
    const nextCache = new Map<string, ReviewerCacheEntry>();
    const tally: LookupTally = {
      made: 0,
      cached: 0,
      asReviewer: 0,
      notReviewer: 0,
      failed: 0,
      deferred: 0,
    };

    for (const entry of merged) {
      if (entry.role !== 'needsLookup') {
        if (config.includeRoles.includes(entry.role)) {
          prs.push({ ...entry, role: entry.role });
        }
        continue;
      }
      const report = reports.get(entry.scopes[0] ?? '');
      const cached = this.reviewerCache.get(entry.key);
      const fresh = cached?.updatedOn === entry.pr.updatedOn ? cached : undefined;

      let answer: ReviewerCacheEntry | undefined;
      if (fresh?.state === 'known') {
        tally.cached += 1;
        answer = fresh;
      } else if (fresh?.state === 'failed' && this.now().getTime() < fresh.retryAt) {
        nextCache.set(entry.key, fresh);
        tally.deferred += 1;
        continue;
      } else if (tally.made >= MAX_REVIEWER_LOOKUPS_PER_POLL) {
        if (cached?.state === 'known') {
          // Over the cap: keep showing a stale answer rather than dropping a known PR.
          nextCache.set(entry.key, cached);
          answer = cached;
        } else {
          tally.deferred += 1;
          continue;
        }
      } else {
        tally.made += 1;
        if (report) {
          report.lookups += 1;
        }
        answer = await this.lookupReviewer(entry, me, signal);
        if (answer.state === 'failed') {
          tally.failed += 1;
          if (report) {
            report.lookupFailures += 1;
          }
          nextCache.set(entry.key, answer);
          continue;
        }
        tally[answer.isReviewer ? 'asReviewer' : 'notReviewer'] += 1;
      }
      nextCache.set(entry.key, answer);
      if (answer.isReviewer) {
        prs.push({ ...entry, role: 'reviewer' });
      }
    }

    this.reviewerCache = nextCache;
    this.reviewerChecksPending = tally.deferred + tally.failed;
    if (this.reviewerChecksPending > 0) {
      this.log.warn(
        `${this.reviewerChecksPending} PR(s) still wait for a reviewer lookup ` +
          `(${tally.failed} failed, ${tally.deferred} deferred; cap ${MAX_REVIEWER_LOOKUPS_PER_POLL} per poll).`,
      );
    }
    return { prs, tally };
  }

  private async lookupReviewer(
    entry: MergedPr,
    me: BitbucketUser,
    signal?: AbortSignal,
  ): Promise<ReviewerCacheEntry> {
    const { updatedOn } = entry.pr;
    const failed = (reason: string): ReviewerCacheEntry => {
      this.log.warn(`Reviewer lookup for ${entry.key} gave no answer: ${reason}`);
      return {
        state: 'failed',
        updatedOn,
        retryAt: this.now().getTime() + REVIEWER_LOOKUP_RETRY_MS,
      };
    };
    try {
      const detail = await this.source.getPullRequest(entry.repo, entry.pr.id, signal);
      if (!detail?.reviewers) {
        return failed('the response had no reviewers field');
      }
      return {
        state: 'known',
        updatedOn,
        isReviewer: detail.reviewers.some((r) => isSameUser(r, me)),
      };
    } catch (error) {
      if (isApiError(error) && (error.kind === 'notFound' || error.kind === 'forbidden')) {
        return failed(`${error.kind} (HTTP ${error.status ?? '?'})`);
      }
      throw error;
    }
  }

  /** One INFO line per source: scope, outcome and how its PRs were classified. */
  private logReports(specs: PrSourceSpec[], reports: Map<string, SourceReport>): void {
    for (const spec of specs) {
      const report = reports.get(spec.scope);
      if (report && report.outcome === 'ok') {
        this.log.info(
          `Source ${report.scope} (${report.kind}): ok, listed=${report.listed}, ` +
            `author=${report.asAuthor}, reviewer=${report.asReviewer}, ` +
            `needsLookup=${report.needsLookup}, filteredOut=${report.filteredOut}, ` +
            `lookups=${report.lookups}, lookupFailures=${report.lookupFailures}`,
        );
      }
    }
  }

  private async loadComments(
    merged: (MergedPr & { role: Role })[],
    signal?: AbortSignal,
  ): Promise<{ prs: PrSnapshot[]; observed: ObservedPr[]; commentRequests: number }> {
    const prs: PrSnapshot[] = [];
    const observed: ObservedPr[] = [];
    let commentRequests = 0;

    for (const { key, repo, pr, role, scopes } of merged) {
      const known = this.store.getPr(key);
      const cached = this.prCache.get(key);
      const changed =
        !known || known.updatedOn !== pr.updatedOn || known.commentCount !== pr.commentCount;

      let comments: PullRequestComment[];
      let truncated: boolean;
      let fetched = false;
      if (changed || !cached) {
        const commentPage = await this.source.listComments(repo, pr.id, signal);
        commentRequests += 1;
        comments = commentPage.items;
        truncated = commentPage.truncated;
        fetched = true;
      } else {
        comments = cached.comments;
        truncated = cached.commentsTruncated;
      }

      prs.push({ key, repo, pr, role, comments, commentsTruncated: truncated });
      observed.push({
        key,
        updatedOn: pr.updatedOn,
        commentCount: pr.commentCount,
        scopes,
        ...(fetched
          ? {
              comments: comments.map((c) => ({
                id: c.id,
                ...(c.author ? { authorUuid: c.author.uuid } : {}),
              })),
            }
          : {}),
      });
    }
    return { prs, observed, commentRequests };
  }

  /** One snapshot per explicit repository (even when empty or failing) plus one per other repo with PRs. */
  private buildSnapshots(
    specs: PrSourceSpec[],
    results: Map<string, SourceResult>,
    prs: PrSnapshot[],
  ): RepoSnapshot[] {
    const byRepo = new Map<string, RepoSnapshot>();
    for (const spec of specs) {
      if (spec.kind !== 'repo') {
        continue;
      }
      const result = results.get(spec.scope);
      byRepo.set(spec.scope.toLowerCase(), {
        repo: spec.repo,
        prs: [],
        ...(result?.fetchedAt ? { fetchedAt: result.fetchedAt } : {}),
        ...(result?.error ? { error: result.error } : {}),
      });
    }
    for (const pr of prs) {
      const id = repoKey(pr.repo).toLowerCase();
      let snapshot = byRepo.get(id);
      if (!snapshot) {
        snapshot = { repo: pr.repo, prs: [], fetchedAt: this.now() };
        byRepo.set(id, snapshot);
      }
      snapshot.prs.push(pr);
    }
    return [...byRepo.values()];
  }
}

/** Tolerated failures of one source; anything else is fatal for the poll. */
function toSourceError(spec: PrSourceSpec, error: unknown): SourceError | undefined {
  if (!isApiError(error)) {
    return undefined;
  }
  const kind: SourceErrorKind | undefined =
    error.kind === 'notFound' || error.kind === 'forbidden'
      ? error.kind
      : spec.kind === 'workspaceAuthored' && error.kind === 'badResponse'
        ? 'unexpected'
        : undefined;
  return kind
    ? {
        kind,
        message: error.message,
        ...(error.status !== undefined ? { status: error.status } : {}),
      }
    : undefined;
}

function okReport(spec: PrSourceSpec): SourceReport {
  return {
    scope: spec.scope,
    kind: spec.kind,
    outcome: 'ok',
    listed: 0,
    asAuthor: 0,
    asReviewer: 0,
    needsLookup: 0,
    filteredOut: 0,
    lookups: 0,
    lookupFailures: 0,
  };
}

function failedReport(spec: PrSourceSpec, error: SourceError): SourceReport {
  return {
    ...okReport(spec),
    outcome: error.kind,
    message: error.message,
    ...(error.status !== undefined ? { httpStatus: error.status } : {}),
  };
}

function describeLookups(tally: LookupTally): string {
  return (
    `Reviewer lookups: made=${tally.made}, cached=${tally.cached}, ` +
    `reviewer=${tally.asReviewer}, notReviewer=${tally.notReviewer}, ` +
    `failed=${tally.failed}, deferred=${tally.deferred}`
  );
}

function wantsReviewer(config: PollConfig): boolean {
  return config.includeRoles.includes('reviewer');
}
