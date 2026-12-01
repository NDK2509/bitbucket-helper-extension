import { ApiError } from './errors';
import { fetchTransport } from './http';
import type { HttpResponse, HttpTransport } from './http';
import {
  mapComment,
  mapConflictState,
  mapPullRequest,
  mapRepository,
  mapUser,
  mapWorkspaceAccess,
} from './mappers';
import type { ConflictState } from './review';
import type {
  BitbucketUser,
  Page,
  PullRequest,
  PullRequestComment,
  RepoRef,
  RepositoryInfo,
  WorkspaceRef,
} from './types';

export const DEFAULT_BASE_URL = 'https://api.bitbucket.org/2.0';
const ALLOWED_HOSTS = new Set(['api.bitbucket.org']);

export interface RateLimitInfo {
  /** `X-RateLimit-NearLimit: true` was seen on the latest response. */
  nearLimit: boolean;
  limit?: number;
}

export interface BitbucketClientOptions {
  /** Returns the full Authorization header value, or undefined when signed out. */
  getAuthorization: () => Promise<string | undefined>;
  transport?: HttpTransport;
  baseUrl?: string;
  timeoutMs?: number;
  /** Safety caps for pagination. */
  maxPrPages?: number;
  maxComments?: number;
}

const PR_PAGE_LEN = 50;
const COMMENT_PAGE_LEN = 100;

/**
 * Read-only Bitbucket Cloud 2.0 client. Sequential requests, `next` links followed
 * verbatim (after a host allowlist check), no automatic retries: the poll scheduler
 * owns backoff. Contains no VS Code imports.
 */
export class BitbucketClient {
  private readonly transport: HttpTransport;
  private readonly baseUrl: string;
  private readonly timeoutMs: number;
  private readonly maxPrPages: number;
  private readonly maxComments: number;
  private rateLimit: RateLimitInfo = { nearLimit: false };

  constructor(private readonly options: BitbucketClientOptions) {
    this.transport = options.transport ?? fetchTransport;
    this.baseUrl = options.baseUrl ?? DEFAULT_BASE_URL;
    this.timeoutMs = options.timeoutMs ?? 20_000;
    this.maxPrPages = options.maxPrPages ?? 10;
    this.maxComments = options.maxComments ?? 500;
  }

  get lastRateLimit(): RateLimitInfo {
    return this.rateLimit;
  }

  async getCurrentUser(signal?: AbortSignal): Promise<BitbucketUser> {
    const body = await this.getJson(`${this.baseUrl}/user`, signal);
    const user = mapUser(body);
    if (!user) {
      throw new ApiError('badResponse', 'Bitbucket returned an unexpected /user payload.');
    }
    return user;
  }

  /** `GET /repositories/{workspace}/{repo}`: whether the repository is visible to the token. */
  async getRepository(repo: RepoRef, signal?: AbortSignal): Promise<RepositoryInfo | undefined> {
    return mapRepository(await this.getJson(this.repoUrl(repo), signal));
  }

  /** Open PRs of one repository, all pages up to the cap. */
  async listOpenPullRequests(repo: RepoRef, signal?: AbortSignal): Promise<Page<PullRequest>> {
    const url = `${this.repoUrl(repo)}/pullrequests?state=OPEN&pagelen=${PR_PAGE_LEN}`;
    return this.paginate(url, mapPullRequest, this.maxPrPages * PR_PAGE_LEN, signal);
  }

  /**
   * One PR by id. Unlike list responses this payload includes `reviewers`
   * (swagger: "the API only includes this list on a pull request's self URL").
   */
  async getPullRequest(
    repo: RepoRef,
    prId: number,
    signal?: AbortSignal,
  ): Promise<PullRequest | undefined> {
    const body = await this.getJson(`${this.repoUrl(repo)}/pullrequests/${prId}`, signal);
    return mapPullRequest(body);
  }

  /**
   * Git conflict state of one PR from `GET .../pullrequests/{id}/mergeability/checks`
   * (scope `read:pullrequest:bitbucket`); undefined when Bitbucket could not tell.
   */
  async getConflictState(
    repo: RepoRef,
    prId: number,
    signal?: AbortSignal,
  ): Promise<ConflictState | undefined> {
    const body = await this.getJson(
      `${this.repoUrl(repo)}/pullrequests/${prId}/mergeability/checks`,
      signal,
    );
    return mapConflictState(body);
  }

  /**
   * Workspaces the signed-in user belongs to (`GET /user/workspaces`, scope
   * `read:workspace:bitbucket`). No `pagelen` is sent: the maximum for this endpoint is
   * unverified, and `next` links are followed instead.
   */
  async listWorkspaces(signal?: AbortSignal): Promise<Page<WorkspaceRef>> {
    return this.paginate(`${this.baseUrl}/user/workspaces`, mapWorkspaceAccess, 1000, signal);
  }

  /**
   * Open PRs authored by `userUuid` in every repository of one workspace
   * (`GET /workspaces/{workspace}/pullrequests/{selected_user}`), all pages up to the cap.
   */
  async listAuthoredPullRequests(
    workspace: string,
    userUuid: string,
    signal?: AbortSignal,
  ): Promise<Page<PullRequest>> {
    const url =
      `${this.baseUrl}/workspaces/${encodeURIComponent(workspace)}` +
      `/pullrequests/${encodeURIComponent(userUuid)}?state=OPEN&pagelen=${PR_PAGE_LEN}`;
    return this.paginate(url, mapPullRequest, this.maxPrPages * PR_PAGE_LEN, signal);
  }

  /** All visible comments (global, inline, replies) of one PR, oldest first. */
  async listComments(
    repo: RepoRef,
    prId: number,
    signal?: AbortSignal,
  ): Promise<Page<PullRequestComment>> {
    const url = `${this.repoUrl(repo)}/pullrequests/${prId}/comments?pagelen=${COMMENT_PAGE_LEN}`;
    return this.paginate(url, mapComment, this.maxComments, signal);
  }

  private repoUrl(repo: RepoRef): string {
    return `${this.baseUrl}/repositories/${encodeURIComponent(repo.workspace)}/${encodeURIComponent(repo.slug)}`;
  }

  private async paginate<T>(
    firstUrl: string,
    map: (value: unknown) => T | undefined,
    maxItems: number,
    signal?: AbortSignal,
  ): Promise<Page<T>> {
    const items: T[] = [];
    let url: string | undefined = firstUrl;
    while (url) {
      const body = await this.getJson(url, signal);
      const values = isRecord(body) && Array.isArray(body.values) ? body.values : undefined;
      if (!values) {
        throw new ApiError('badResponse', 'Bitbucket returned an unexpected list payload.');
      }
      for (const value of values) {
        const mapped = map(value);
        if (mapped !== undefined) {
          items.push(mapped);
        }
      }
      const next: unknown = isRecord(body) ? body.next : undefined;
      url = typeof next === 'string' && next.length > 0 ? next : undefined;
      if (url && items.length >= maxItems) {
        return { items: items.slice(0, maxItems), truncated: true };
      }
    }
    return { items, truncated: false };
  }

  private async getJson(url: string, signal?: AbortSignal): Promise<unknown> {
    assertAllowedUrl(url);
    const authorization = await this.options.getAuthorization();
    if (!authorization) {
      throw new ApiError('auth', 'Not signed in to Bitbucket.');
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(new TimeoutMarker()), this.timeoutMs);
    const onAbort = (): void => controller.abort(signal?.reason);
    signal?.addEventListener('abort', onAbort, { once: true });
    if (signal?.aborted) {
      onAbort();
    }

    let response: HttpResponse;
    try {
      if (controller.signal.aborted) {
        throw new Error('aborted before sending');
      }
      response = await this.transport({
        url,
        headers: { Authorization: authorization, Accept: 'application/json' },
        signal: controller.signal,
      });
    } catch (error) {
      if (controller.signal.aborted) {
        const timedOut = controller.signal.reason instanceof TimeoutMarker;
        throw timedOut
          ? new ApiError('timeout', 'Bitbucket did not respond in time.')
          : new ApiError('aborted', 'The request was cancelled.');
      }
      throw new ApiError('network', `Could not reach Bitbucket (${describeNetworkError(error)}).`);
    } finally {
      clearTimeout(timeout);
      signal?.removeEventListener('abort', onAbort);
    }

    this.recordRateLimit(response);
    return this.readBody(response);
  }

  private async readBody(response: HttpResponse): Promise<unknown> {
    const { status } = response;
    if (status >= 200 && status < 300) {
      try {
        return JSON.parse(await response.text()) as unknown;
      } catch {
        throw new ApiError(
          'badResponse',
          'Bitbucket returned a body that is not valid JSON.',
          status,
        );
      }
    }
    switch (status) {
      case 401:
        throw new ApiError(
          'auth',
          'Bitbucket rejected the credentials (401). Sign in again.',
          status,
        );
      case 403:
        throw new ApiError(
          'forbidden',
          'Access denied (403). The token may lack a required scope or access to this repository.',
          status,
        );
      case 404:
        throw new ApiError(
          'notFound',
          'Not found (404). Check the repository name and access.',
          status,
        );
      case 429:
        throw new ApiError(
          'rateLimited',
          'Bitbucket rate limit exceeded (429).',
          status,
          parseRetryAfter(response.headers.get('Retry-After')),
        );
      default:
        if (status >= 500) {
          throw new ApiError('server', `Bitbucket server error (${status}).`, status);
        }
        throw new ApiError(
          'badResponse',
          `Unexpected response from Bitbucket (${status}).`,
          status,
        );
    }
  }

  private recordRateLimit(response: HttpResponse): void {
    const nearLimit = response.headers.get('X-RateLimit-NearLimit')?.toLowerCase() === 'true';
    const limit = Number(response.headers.get('X-RateLimit-Limit'));
    this.rateLimit = Number.isFinite(limit) && limit > 0 ? { nearLimit, limit } : { nearLimit };
  }
}

class TimeoutMarker {}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/** Credentials are only ever sent to https://api.bitbucket.org (also guards `next` links). */
export function assertAllowedUrl(url: string): void {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new ApiError('blockedUrl', 'Refusing to request an invalid URL.');
  }
  if (parsed.protocol !== 'https:' || !ALLOWED_HOSTS.has(parsed.hostname) || parsed.port !== '') {
    throw new ApiError('blockedUrl', `Refusing to send credentials to ${parsed.hostname}.`);
  }
}

/** `Retry-After` is either delta-seconds or an HTTP date; returns milliseconds. */
export function parseRetryAfter(
  value: string | null,
  now: number = Date.now(),
): number | undefined {
  if (!value) {
    return undefined;
  }
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.round(seconds * 1000);
  }
  const date = Date.parse(value);
  return Number.isNaN(date) ? undefined : Math.max(0, date - now);
}

function describeNetworkError(error: unknown): string {
  const code = (error as { cause?: { code?: unknown } } | undefined)?.cause?.code;
  return typeof code === 'string' ? code : 'network error';
}
