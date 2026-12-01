import { beforeEach, describe, expect, it } from 'vitest';
import { ApiError } from '../../../src/api/errors';
import type { Page, WorkspaceRef } from '../../../src/api/types';
import { WORKSPACE_CACHE_KEY, WorkspaceDirectory } from '../../../src/discovery/workspaceDirectory';
import { filterWorkspaces } from '../../../src/discovery/workspaceFilter';
import { shouldShowFirstRunNotice } from '../../../src/discovery/firstRunNotice';
import { FakeMemento, testLogger } from '../helpers';

const A: WorkspaceRef = { slug: 'alpha', uuid: '{a}' };
const B: WorkspaceRef = { slug: 'Beta', uuid: '{b}' };

let memento: FakeMemento;
let clock: Date;
let calls: number;
let reply: () => Page<WorkspaceRef>;

function directory(): WorkspaceDirectory {
  return new WorkspaceDirectory(
    {
      async listWorkspaces() {
        calls += 1;
        return reply();
      },
    },
    memento,
    testLogger,
    () => clock,
  );
}

beforeEach(() => {
  memento = new FakeMemento();
  clock = new Date('2026-11-30T12:00:00Z');
  calls = 0;
  reply = () => ({ items: [A, B], truncated: false });
});

describe('WorkspaceDirectory', () => {
  it('fetches once, then serves the cache until the TTL passes', async () => {
    const dir = directory();
    expect(await dir.list('{me}', 24)).toEqual({
      status: 'ok',
      workspaces: [A, B],
      fromCache: false,
    });
    expect(await dir.list('{me}', 24)).toMatchObject({ fromCache: true });
    expect(calls).toBe(1);

    clock = new Date(clock.getTime() + 25 * 3_600_000);
    expect(await dir.list('{me}', 24)).toMatchObject({ fromCache: false });
    expect(calls).toBe(2);
  });

  it('stores identifiers only', async () => {
    await directory().list('{me}', 24);
    expect(memento.data.get(WORKSPACE_CACHE_KEY)).toEqual({
      userUuid: '{me}',
      fetchedAt: '2026-11-30T12:00:00.000Z',
      workspaces: [A, B],
    });
  });

  it('survives a restart (a new instance reads the persisted cache)', async () => {
    await directory().list('{me}', 24);
    expect(await directory().list('{me}', 24)).toMatchObject({ fromCache: true });
    expect(calls).toBe(1);
  });

  it('ignores the cache of another account and corrupt cache entries', async () => {
    await directory().list('{me}', 24);
    await directory().list('{you}', 24);
    expect(calls).toBe(2);
    memento.data.set(WORKSPACE_CACHE_KEY, { workspaces: 'nope' });
    await directory().list('{you}', 24);
    expect(calls).toBe(3);
  });

  it('clear() forces a refetch', async () => {
    const dir = directory();
    await dir.list('{me}', 24);
    await dir.clear();
    await dir.list('{me}', 24);
    expect(calls).toBe(2);
  });

  it('caches an empty list too', async () => {
    reply = () => ({ items: [], truncated: false });
    const dir = directory();
    expect(await dir.list('{me}', 24)).toEqual({ status: 'ok', workspaces: [], fromCache: false });
    await dir.list('{me}', 24);
    expect(calls).toBe(1);
  });

  it('drops duplicate slugs case-insensitively', async () => {
    reply = () => ({ items: [A, { slug: 'ALPHA', uuid: '{x}' }], truncated: false });
    expect(await directory().list('{me}', 24)).toMatchObject({ workspaces: [A] });
  });

  it('reports 403 as forbidden without caching it', async () => {
    reply = () => {
      throw new ApiError('forbidden', 'denied', 403);
    };
    const dir = directory();
    expect(await dir.list('{me}', 24)).toEqual({ status: 'forbidden' });
    expect(memento.data.has(WORKSPACE_CACHE_KEY)).toBe(false);
  });

  it.each(['auth', 'rateLimited', 'network', 'server', 'timeout'] as const)(
    'propagates %s errors',
    async (kind) => {
      reply = () => {
        throw new ApiError(kind, kind);
      };
      await expect(directory().list('{me}', 24)).rejects.toMatchObject({ kind });
    },
  );
});

describe('filterWorkspaces', () => {
  it('returns everything when no filter is set', () => {
    expect(filterWorkspaces([A, B], { include: [], exclude: [] })).toEqual([A, B]);
  });

  it('includes case-insensitively and lets exclude win', () => {
    expect(filterWorkspaces([A, B], { include: ['beta'], exclude: [] })).toEqual([B]);
    expect(filterWorkspaces([A, B], { include: ['alpha', 'beta'], exclude: ['BETA'] })).toEqual([
      A,
    ]);
    expect(filterWorkspaces([A, B], { include: [], exclude: ['alpha'] })).toEqual([B]);
  });
});

describe('shouldShowFirstRunNotice', () => {
  it('shows once, and again only after a change of more than 50%', () => {
    expect(shouldShowFirstRunNotice(undefined, 3)).toBe(true);
    expect(shouldShowFirstRunNotice(3, 3)).toBe(false);
    expect(shouldShowFirstRunNotice(4, 6)).toBe(false); // exactly 50%
    expect(shouldShowFirstRunNotice(4, 7)).toBe(true);
    expect(shouldShowFirstRunNotice(4, 1)).toBe(true);
    expect(shouldShowFirstRunNotice(0, 2)).toBe(true);
    expect(shouldShowFirstRunNotice(0, 0)).toBe(false);
  });
});
