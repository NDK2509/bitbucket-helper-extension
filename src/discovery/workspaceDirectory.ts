import { isApiError } from '../api/errors';
import type { Page, WorkspaceRef } from '../api/types';
import type { KeyValueStore } from '../state/types';
import type { Logger } from '../util/logger';

export const WORKSPACE_CACHE_KEY = 'bitbucketPr.discovery.workspaces';

/** The one client call the directory needs (lets tests pass a fake). */
export interface WorkspaceLister {
  listWorkspaces(signal?: AbortSignal): Promise<Page<WorkspaceRef>>;
}

export type WorkspaceListing =
  | { status: 'ok'; workspaces: WorkspaceRef[]; fromCache: boolean }
  /** `GET /user/workspaces` answered 403: the token most likely lacks `read:workspace:bitbucket`. */
  | { status: 'forbidden' };

interface CachedWorkspaces {
  userUuid: string;
  fetchedAt: string;
  workspaces: WorkspaceRef[];
}

function isCachedWorkspaces(value: unknown): value is CachedWorkspaces {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const candidate = value as Partial<CachedWorkspaces>;
  return (
    typeof candidate.userUuid === 'string' &&
    typeof candidate.fetchedAt === 'string' &&
    Array.isArray(candidate.workspaces) &&
    candidate.workspaces.every(
      (w) => typeof w?.slug === 'string' && w.slug !== '' && typeof w.uuid === 'string',
    )
  );
}

/**
 * The signed-in user's workspaces, cached in `globalState` for a TTL. Only slugs and uuids
 * are stored (no names, no PR data). A cache written for another account is ignored.
 */
export class WorkspaceDirectory {
  constructor(
    private readonly lister: WorkspaceLister,
    private readonly storage: KeyValueStore,
    private readonly log: Logger,
    private readonly now: () => Date = () => new Date(),
  ) {}

  /**
   * Returns the cached list while it is younger than `ttlHours`, otherwise calls
   * `GET /user/workspaces`. 403 is reported as `forbidden` (and never cached); every other
   * error propagates so the scheduler's auth/backoff handling applies.
   */
  async list(userUuid: string, ttlHours: number, signal?: AbortSignal): Promise<WorkspaceListing> {
    const cached = this.readCache(userUuid, ttlHours);
    if (cached) {
      return { status: 'ok', workspaces: cached, fromCache: true };
    }
    let page: Page<WorkspaceRef>;
    try {
      page = await this.lister.listWorkspaces(signal);
    } catch (error) {
      if (isApiError(error) && error.kind === 'forbidden') {
        return { status: 'forbidden' };
      }
      throw error;
    }
    if (page.truncated) {
      this.log.warn('The workspace list was truncated at the fetch cap.');
    }
    const workspaces = dedupeBySlug(page.items);
    const entry: CachedWorkspaces = {
      userUuid,
      fetchedAt: this.now().toISOString(),
      workspaces,
    };
    await this.storage.update(WORKSPACE_CACHE_KEY, entry);
    return { status: 'ok', workspaces, fromCache: false };
  }

  /** Drops the cache (rescan, sign-out) so the next `list` calls the API. */
  async clear(): Promise<void> {
    await this.storage.update(WORKSPACE_CACHE_KEY, undefined);
  }

  private readCache(userUuid: string, ttlHours: number): WorkspaceRef[] | undefined {
    const stored = this.storage.get<unknown>(WORKSPACE_CACHE_KEY);
    if (!isCachedWorkspaces(stored) || stored.userUuid !== userUuid) {
      return undefined;
    }
    const ageMs = this.now().getTime() - Date.parse(stored.fetchedAt);
    return Number.isFinite(ageMs) && ageMs >= 0 && ageMs < ttlHours * 3_600_000
      ? stored.workspaces
      : undefined;
  }
}

function dedupeBySlug(workspaces: WorkspaceRef[]): WorkspaceRef[] {
  const seen = new Set<string>();
  return workspaces.filter((w) => {
    const id = w.slug.toLowerCase();
    if (seen.has(id)) {
      return false;
    }
    seen.add(id);
    return true;
  });
}
