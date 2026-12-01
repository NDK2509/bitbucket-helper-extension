import { isApiError } from '../api/errors';
import { isSameUser } from '../api/identity';
import { mergeRuleFor } from '../api/mergeRule';
import type { MergePolicy, MergeRule } from '../api/mergeRule';
import { mergeReadiness, myReviewState } from '../api/review';
import type { ConflictState, MergeReadiness, MyReview } from '../api/review';
import { collectKnownPeople } from '../api/people';
import type { KnownPerson } from '../api/people';
import { repoKey } from '../api/types';
import type {
  BitbucketUser,
  Page,
  Participant,
  PullRequest,
  PullRequestComment,
  RepoRef,
} from '../api/types';
import type { WorkspaceDirectory } from '../discovery/workspaceDirectory';
import { filterWorkspaces } from '../discovery/workspaceFilter';
import type { StateStore } from '../state/stateStore';
import type { NewActivity, ObservedPr } from '../state/types';
import type { Logger } from '../util/logger';
import { mergeVerdict, nextMergeReadyMark } from './mergeReadyAlerts';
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
  getConflictState(
    repo: RepoRef,
    prId: number,
    signal?: AbortSignal,
  ): Promise<ConflictState | undefined>;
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
  /** Which approvals make my own PR "ready to merge" (rules per repository). */
  mergePolicy: MergePolicy;
  statusDots: StatusDotsConfig;
}

export interface StatusDotsConfig {
  /** False: no approval, participants or conflict request is ever made. */
  enabled: boolean;
  /** Refresh interval of my approval on PRs I review. */
  reviewRefreshMs: number;
  /** Refresh interval of approvals and conflicts on PRs I authored. */
  mergeRefreshMs: number;
}

export interface PrSnapshot {
  key: string;
  repo: RepoRef;
  pr: PullRequest;
  role: Role;
  /**
   * What I did as a reviewer. Undefined for authored PRs (never asked) and whenever
   * Bitbucket has not told yet (list payloads omit `participants`; lookup pending or failed).
   */
  review?: MyReview;
  /** Authored PRs only: the rule in force for this repository; undefined when merge-ready is off for it. */
  mergeRule?: MergeRule;
  /** Authored PRs only: the approval rule's verdict; undefined when off or unknown. */
  mergeReadiness?: MergeReadiness;
  /** Authored PRs only: undefined means "unknown", never "no conflict". */
  conflict?: ConflictState;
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
  /** PRs I authored that became ready to merge in this poll (each is announced once). */
  mergeReady: string[];
  nearLimit: boolean;
  signedInAs: BitbucketUser;
}

/** A failed reviewer lookup is retried after this long, even if the PR did not change. */
export const REVIEWER_LOOKUP_RETRY_MS = 5 * 60_000;

/**
 * At most this many conflict checks are made in one poll (authored PRs only); the rest
 * wait for the next poll.
 */
export const MAX_CONFLICT_CHECKS_PER_POLL = 15;

/**
 * At most this many per-PR lookups (reviewer role, my approval, approvals on my own PRs)
 * are made in one poll; the rest wait for the next poll.
 */
export const MAX_REVIEWER_LOOKUPS_PER_POLL = 25;

/** A refresh that failed keeps the earlier answer for this many refresh intervals, then it becomes unknown. */
export const STALE_ANSWER_INTERVALS = 3;

interface SourceResult {
  spec: PrSourceSpec;
  candidates: Candidate[];
  fetchedAt?: Date;
  error?: SourceError;
  report: SourceReport;
}

/**
 * Per-PR lookup answer. `known`: Bitbucket answered at `fetchedAt` (`participants` is
 * undefined when the payload lacked it). `failed`: no answer (retried at `retryAt`).
 * A PR I review or author is asked again after its refresh interval even when
 * `updated_on` did not move (whether approving bumps it is unverified); a failed refresh
 * waits until `retryAfter`.
 */
type DetailCacheEntry =
  | {
      state: 'known';
      updatedOn: string;
      isReviewer: boolean;
      participants?: Participant[];
      fetchedAt: number;
      retryAfter?: number;
    }
  | { state: 'failed'; updatedOn: string; retryAt: number };

/**
 * `state` undefined: no answer yet (`fetchedAt` 0, retried at `retryAfter`). Conflicts
 * usually appear when the destination branch moves, which need not change the PR
 * (unverified), so the answer is also refreshed over time.
 */
interface ConflictCacheEntry {
  updatedOn: string;
  state?: ConflictState;
  fetchedAt: number;
  retryAfter?: number;
}

type ResolvedPr = MergedPr & {
  role: Role;
  review?: MyReview;
  mergeRule?: MergeRule;
  mergeReadiness?: MergeReadiness;
  conflict?: ConflictState;
};

interface LookupTally {
  made: number;
  cached: number;
  asReviewer: number;
  notReviewer: number;
  failed: number;
  /** Waiting: over the cap, or a failed lookup not yet due for a retry. */
  deferred: number;
  /** PRs whose role is known but whose `participants` are not (shown anyway, without approval status). */
  participantsUnknown: number;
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
  private detailCache = new Map<string, DetailCacheEntry>();
  /** Git conflict answers for my authored PRs, valid while `updatedOn` is unchanged and until `refreshAt`. */
  private conflictCache = new Map<string, ConflictCacheEntry>();
  /** Answers fetched before this time are asked again (manual refresh, view reveal, focus). */
  private expireBefore = 0;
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

  /**
   * People seen on the tracked PRs (participants and reviewers of looked-up PRs, and PR
   * authors), without me; what the "configure merge rules" command offers.
   */
  getKnownPeople(): KnownPerson[] {
    const participants = [...this.detailCache.values()].flatMap((entry) =>
      entry.state === 'known' ? (entry.participants ?? []).map((p) => p.user) : [],
    );
    const authors = this.snapshots.flatMap((s) =>
      s.prs.flatMap((p) => (p.pr.author ? [p.pr.author] : [])),
    );
    return collectKnownPeople([...participants, ...authors], this.store.identity);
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
    this.detailCache.clear();
    this.conflictCache.clear();
    this.expireBefore = 0;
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

  /**
   * Makes approval and conflict answers older than `minAgeMs` due again on the next poll
   * (manual refresh: 0; sidebar revealed or window focused: a couple of minutes), and
   * forgets pending retry delays. The per-poll caps still apply; the rest follows on the
   * next polls.
   */
  expireStatus(minAgeMs: number): void {
    this.expireBefore = this.now().getTime() - minAgeMs;
    for (const entry of this.detailCache.values()) {
      if (entry.state === 'known') {
        delete entry.retryAfter;
      }
    }
    for (const entry of this.conflictCache.values()) {
      delete entry.retryAfter;
    }
  }

  /**
   * Whether an answer that can change over time (`intervalMs` defined) must be fetched
   * again: after its retry delay, when forced by `expireStatus`, or when the interval passed.
   */
  private isDue(
    entry: { fetchedAt: number; retryAfter?: number },
    intervalMs: number | undefined,
  ): boolean {
    if (intervalMs === undefined) {
      return false;
    }
    const now = this.now().getTime();
    if (entry.retryAfter !== undefined && now < entry.retryAfter) {
      return false;
    }
    return entry.fetchedAt < this.expireBefore || now - entry.fetchedAt >= intervalMs;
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
    const conflicts = await this.attachConflicts(resolved.prs, config, signal);
    requests += conflicts.made;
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
    const mergeReady = this.trackMergeReady(prs);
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
    this.log.info(`Conflict checks: made=${conflicts.made}, unknown=${conflicts.unknown}`);
    return { activity, mergeReady, nearLimit: this.source.lastRateLimit.nearLimit, signedInAs: me };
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
   * carries `reviewers` and `participants`), at most MAX_REVIEWER_LOOKUPS_PER_POLL per
   * poll. The same lookup gives `participants` for PRs whose role is already known and
   * that need them (status dots on): PRs I review (my approval) and, when the merge-ready
   * rule is on, PRs I authored. An answer is cached per `updated_on` and, for those PRs,
   * asked again after the refresh interval; a lookup that gave no answer is retried after
   * REVIEWER_LOOKUP_RETRY_MS instead of being remembered as "not a reviewer", and an
   * earlier approval list is trusted for at most STALE_ANSWER_INTERVALS intervals. A PR
   * whose role is known is shown even while its `participants` are unknown. Returns the
   * PRs whose role is known and wanted.
   */
  private async resolveRoles(
    merged: MergedPr[],
    me: BitbucketUser,
    config: PollConfig,
    reports: Map<string, SourceReport>,
    signal?: AbortSignal,
  ): Promise<{ prs: ResolvedPr[]; tally: LookupTally }> {
    const prs: ResolvedPr[] = [];
    const nextCache = new Map<string, DetailCacheEntry>();
    const tally: LookupTally = {
      made: 0,
      cached: 0,
      asReviewer: 0,
      notReviewer: 0,
      failed: 0,
      deferred: 0,
      participantsUnknown: 0,
    };
    const { statusDots, mergePolicy } = config;
    const wantsParticipants = (role: Role, repo: RepoRef): boolean =>
      statusDots.enabled && (role === 'reviewer' || mergeRuleFor(mergePolicy, repo) !== undefined);
    /** Refresh interval of an answer; undefined: it only changes with `updated_on`. */
    const intervalFor = (
      role: Role | undefined,
      isReviewer: boolean,
      repo: RepoRef,
    ): number | undefined => {
      if (!statusDots.enabled) {
        return undefined;
      }
      if (role === 'author') {
        return mergeRuleFor(mergePolicy, repo) ? statusDots.mergeRefreshMs : undefined;
      }
      return role === 'reviewer' || isReviewer ? statusDots.reviewRefreshMs : undefined;
    };
    const resolved = (
      entry: MergedPr,
      role: Role,
      participants: Participant[] | undefined,
    ): ResolvedPr => {
      if (!participants && wantsParticipants(role, entry.repo)) {
        tally.participantsUnknown += 1;
      }
      const detail = { participants, author: entry.pr.author };
      const review = role === 'reviewer' ? myReviewState(detail, me) : undefined;
      const rule = role === 'author' ? mergeRuleFor(mergePolicy, entry.repo) : undefined;
      const readiness = rule
        ? mergeReadiness(detail, me, rule, mergePolicy.requiredOnlyWhenReviewer)
        : undefined;
      return {
        ...entry,
        role,
        ...(review ? { review } : {}),
        ...(rule ? { mergeRule: rule } : {}),
        ...(readiness ? { mergeReadiness: readiness } : {}),
      };
    };

    for (const entry of merged) {
      const knownRole = entry.role === 'needsLookup' ? undefined : entry.role;
      if (knownRole) {
        if (!config.includeRoles.includes(knownRole)) {
          continue;
        }
        const listed = entry.pr.participants?.length ? entry.pr.participants : undefined;
        if (listed || !wantsParticipants(knownRole, entry.repo)) {
          prs.push(resolved(entry, knownRole, listed));
          continue;
        }
      }
      /** No answer (yet): a PR with a known role is shown without approval data, others stay hidden. */
      const unanswered = (kind: 'failed' | 'deferred'): void => {
        if (knownRole) {
          prs.push(resolved(entry, knownRole, undefined));
        } else {
          tally[kind] += 1;
        }
      };

      const report = reports.get(entry.scopes[0] ?? '');
      const cached = this.detailCache.get(entry.key);
      const sameVersion = cached?.updatedOn === entry.pr.updatedOn ? cached : undefined;
      const interval =
        sameVersion?.state === 'known'
          ? intervalFor(knownRole, sameVersion.isReviewer, entry.repo)
          : undefined;
      const due = sameVersion?.state === 'known' && this.isDue(sameVersion, interval);
      const fresh = due ? undefined : sameVersion;

      let answer: Extract<DetailCacheEntry, { state: 'known' }>;
      if (fresh?.state === 'known') {
        tally.cached += 1;
        answer = fresh;
      } else if (fresh?.state === 'failed' && this.now().getTime() < fresh.retryAt) {
        nextCache.set(entry.key, fresh);
        unanswered('deferred');
        continue;
      } else if (tally.made >= MAX_REVIEWER_LOOKUPS_PER_POLL) {
        if (cached?.state === 'known') {
          // Over the cap: keep showing a stale answer rather than dropping a known PR.
          nextCache.set(entry.key, cached);
          answer = cached;
        } else {
          unanswered('deferred');
          continue;
        }
      } else {
        tally.made += 1;
        if (report) {
          report.lookups += 1;
        }
        const looked = await this.lookupDetail(entry, me, signal);
        if (looked.state === 'known') {
          tally[looked.isReviewer ? 'asReviewer' : 'notReviewer'] += 1;
          answer = looked;
        } else {
          if (report) {
            report.lookupFailures += 1;
          }
          if (sameVersion?.state === 'known') {
            // Only a refresh failed: keep the earlier answer (trusted for a while) and retry soon.
            answer = {
              ...sameVersion,
              retryAfter: this.now().getTime() + REVIEWER_LOOKUP_RETRY_MS,
            };
          } else {
            nextCache.set(entry.key, looked);
            unanswered('failed');
            continue;
          }
        }
      }
      nextCache.set(entry.key, answer);
      const role = knownRole ?? (answer.isReviewer ? 'reviewer' : undefined);
      if (role) {
        const staleAfter = intervalFor(knownRole, answer.isReviewer, entry.repo);
        const trusted =
          staleAfter === undefined ||
          this.now().getTime() - answer.fetchedAt < STALE_ANSWER_INTERVALS * staleAfter;
        prs.push(resolved(entry, role, trusted ? answer.participants : undefined));
      }
    }

    this.detailCache = nextCache;
    this.reviewerChecksPending = tally.deferred + tally.failed;
    if (this.reviewerChecksPending > 0) {
      this.log.warn(
        `${this.reviewerChecksPending} PR(s) still wait for a reviewer lookup ` +
          `(${tally.failed} failed, ${tally.deferred} deferred; cap ${MAX_REVIEWER_LOOKUPS_PER_POLL} per poll).`,
      );
    }
    return { prs, tally };
  }

  private async lookupDetail(
    entry: MergedPr,
    me: BitbucketUser,
    signal?: AbortSignal,
  ): Promise<DetailCacheEntry> {
    const { updatedOn } = entry.pr;
    const failed = (reason: string): DetailCacheEntry => {
      this.log.warn(`Lookup for ${entry.key} gave no answer: ${reason}`);
      return {
        state: 'failed',
        updatedOn,
        retryAt: this.now().getTime() + REVIEWER_LOOKUP_RETRY_MS,
      };
    };
    try {
      const detail = await this.source.getPullRequest(entry.repo, entry.pr.id, signal);
      // Only a PR of undetermined role needs `reviewers` to be settled.
      if (!detail || (entry.role === 'needsLookup' && !detail.reviewers)) {
        return failed('the response had no reviewers field');
      }
      const participants = detail.participants?.length ? detail.participants : undefined;
      return {
        state: 'known',
        updatedOn,
        isReviewer: detail.reviewers?.some((r) => isSameUser(r, me)) ?? false,
        ...(participants ? { participants } : {}),
        fetchedAt: this.now().getTime(),
      };
    } catch (error) {
      if (isApiError(error) && (error.kind === 'notFound' || error.kind === 'forbidden')) {
        return failed(`${error.kind} (HTTP ${error.status ?? '?'})`);
      }
      throw error;
    }
  }

  /**
   * Adds the git conflict state to my authored PRs (and only those; nothing with status
   * dots off), one `mergeability/checks` request per PR, cached per `updated_on` and asked
   * again after the merge refresh interval, at most MAX_CONFLICT_CHECKS_PER_POLL per poll.
   * A check that cannot answer (403, 404, 5xx, unexpected payload, or a 429 of this
   * endpoint) leaves the state unknown and is retried later; an earlier answer is trusted
   * for at most STALE_ANSWER_INTERVALS intervals. It never fails the poll. Auth, network
   * and timeout errors propagate.
   */
  private async attachConflicts(
    prs: ResolvedPr[],
    config: PollConfig,
    signal?: AbortSignal,
  ): Promise<{ made: number; unknown: number }> {
    const next = new Map<string, ConflictCacheEntry>();
    let made = 0;
    let unknown = 0;
    if (!config.statusDots.enabled) {
      this.conflictCache = next;
      return { made, unknown };
    }
    const interval = config.statusDots.mergeRefreshMs;
    let rateLimited = false;

    for (const pr of prs) {
      if (pr.role !== 'author') {
        continue;
      }
      const { updatedOn } = pr.pr;
      const cached = this.conflictCache.get(pr.key);
      const sameVersion = cached?.updatedOn === updatedOn ? cached : undefined;
      let entry = sameVersion && !this.isDue(sameVersion, interval) ? sameVersion : undefined;
      if (!entry) {
        if (rateLimited || made >= MAX_CONFLICT_CHECKS_PER_POLL) {
          entry = sameVersion; // stale but same version: better than nothing
        } else {
          made += 1;
          const checked = await this.checkConflict(pr, signal);
          rateLimited = checked.rateLimited;
          entry = checked.failed
            ? {
                updatedOn,
                fetchedAt: sameVersion?.fetchedAt ?? 0,
                ...(sameVersion?.state ? { state: sameVersion.state } : {}),
                retryAfter: this.now().getTime() + REVIEWER_LOOKUP_RETRY_MS,
              }
            : { updatedOn, state: checked.state, fetchedAt: this.now().getTime() };
        }
      }
      if (entry) {
        next.set(pr.key, entry);
      }
      const trusted =
        entry?.state !== undefined &&
        this.now().getTime() - entry.fetchedAt < STALE_ANSWER_INTERVALS * interval;
      if (entry?.state && trusted) {
        pr.conflict = entry.state;
      } else {
        unknown += 1;
      }
    }
    this.conflictCache = next;
    return { made, unknown };
  }

  private async checkConflict(
    pr: ResolvedPr,
    signal?: AbortSignal,
  ): Promise<
    | { failed: false; state: ConflictState; rateLimited: false }
    | { failed: true; rateLimited: boolean }
  > {
    try {
      const state = await this.source.getConflictState(pr.repo, pr.pr.id, signal);
      return state
        ? { failed: false, state, rateLimited: false }
        : { failed: true, rateLimited: false };
    } catch (error) {
      if (
        isApiError(error) &&
        ['notFound', 'forbidden', 'rateLimited', 'server', 'badResponse'].includes(error.kind)
      ) {
        this.log.warn(
          `Conflict check for ${pr.key} gave no answer: ${error.kind} (HTTP ${error.status ?? '?'})`,
        );
        return { failed: true, rateLimited: error.kind === 'rateLimited' };
      }
      throw error;
    }
  }

  /**
   * Folds this poll's merge-ready judgements into the state and returns the PRs that just
   * became ready (see `nextMergeReadyMark`). Runs on every poll, whatever the notification
   * settings, so enabling notifications later does not announce what was ready before.
   */
  private trackMergeReady(prs: PrSnapshot[]): string[] {
    const announce: string[] = [];
    for (const snapshot of prs) {
      const verdict = mergeVerdict(snapshot);
      if (!verdict) {
        continue;
      }
      const step = nextMergeReadyMark(this.store.getMergeReadyMark(snapshot.key), verdict);
      this.store.setMergeReadyMark(snapshot.key, step.mark);
      if (step.alert) {
        announce.push(snapshot.key);
      }
    }
    return announce;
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
    merged: ResolvedPr[],
    signal?: AbortSignal,
  ): Promise<{ prs: PrSnapshot[]; observed: ObservedPr[]; commentRequests: number }> {
    const prs: PrSnapshot[] = [];
    const observed: ObservedPr[] = [];
    let commentRequests = 0;

    for (const {
      key,
      repo,
      pr,
      role,
      review,
      mergeRule,
      mergeReadiness,
      conflict,
      scopes,
    } of merged) {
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

      prs.push({
        key,
        repo,
        pr,
        role,
        ...(review ? { review } : {}),
        ...(mergeRule ? { mergeRule } : {}),
        ...(mergeReadiness ? { mergeReadiness } : {}),
        ...(conflict ? { conflict } : {}),
        comments,
        commentsTruncated: truncated,
      });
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
    `failed=${tally.failed}, deferred=${tally.deferred}, participantsUnknown=${tally.participantsUnknown}`
  );
}

function wantsReviewer(config: PollConfig): boolean {
  return config.includeRoles.includes('reviewer');
}
