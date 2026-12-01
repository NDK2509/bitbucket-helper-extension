import { afterEach, describe, expect, it, vi } from 'vitest';
import { authorizationHeader } from '../../../src/api/auth';
import { BitbucketClient, assertAllowedUrl, parseRetryAfter } from '../../../src/api/client';
import { ApiError } from '../../../src/api/errors';
import { mockTransport } from '../helpers';

const BASE = 'https://api.bitbucket.org/2.0';
const REPO = { workspace: 'ws', slug: 'repo' };
const SECRET = 'super-secret-token-value';

function client(replies: Parameters<typeof mockTransport>[0], extra = {}) {
  const mock = mockTransport(replies);
  const instance = new BitbucketClient({
    getAuthorization: async () =>
      authorizationHeader({ kind: 'basic', email: 'a@b.c', token: SECRET }),
    transport: mock.transport,
    ...extra,
  });
  return { instance, ...mock };
}

async function kindOf(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    return error instanceof ApiError ? error.kind : 'not-api-error';
  }
  return 'no-error';
}

afterEach(() => {
  vi.useRealTimers();
});

describe('authorizationHeader', () => {
  it('builds Basic and Bearer values', () => {
    expect(authorizationHeader({ kind: 'basic', email: 'a@b.c', token: 't' })).toBe(
      `Basic ${Buffer.from('a@b.c:t').toString('base64')}`,
    );
    expect(authorizationHeader({ kind: 'bearer', token: 't' })).toBe('Bearer t');
  });
});

describe('BitbucketClient', () => {
  it('sends the auth header to /user and maps the user', async () => {
    const { instance, requests } = client({
      [`${BASE}/user`]: { body: { uuid: '{u}', display_name: 'Una', account_id: 'x' } },
    });
    await expect(instance.getCurrentUser()).resolves.toEqual({
      uuid: '{u}',
      displayName: 'Una',
      accountId: 'x',
    });
    expect(requests[0]?.headers.Authorization).toMatch(/^Basic /);
    expect(requests[0]?.headers.Accept).toBe('application/json');
  });

  it('reads one repository (and reports a 404 as notFound)', async () => {
    const { instance, requests } = client({
      [`${BASE}/repositories/ws/repo`]: { body: { full_name: 'ws/repo' } },
      [`${BASE}/repositories/ws/gone`]: { status: 404 },
    });
    await expect(instance.getRepository({ workspace: 'ws', slug: 'repo' })).resolves.toEqual({
      fullName: 'ws/repo',
    });
    await expect(instance.getRepository({ workspace: 'ws', slug: 'gone' })).rejects.toMatchObject({
      kind: 'notFound',
      status: 404,
    });
    expect(requests).toHaveLength(2);
  });

  it('follows `next` links verbatim across pages', async () => {
    const first = `${BASE}/repositories/ws/repo/pullrequests?state=OPEN&pagelen=50`;
    const second = `${BASE}/repositories/ws/repo/pullrequests?state=OPEN&pagelen=50&page=2`;
    const { instance, requests } = client({
      [first]: { body: { values: [{ id: 1, updated_on: 't1' }], next: second } },
      [second]: { body: { values: [{ id: 2, updated_on: 't2' }] } },
    });
    const page = await instance.listOpenPullRequests(REPO);
    expect(page.items.map((p) => p.id)).toEqual([1, 2]);
    expect(page.truncated).toBe(false);
    expect(requests.map((r) => r.url)).toEqual([first, second]);
  });

  it('lists my workspaces, following next, without sending pagelen', async () => {
    const first = `${BASE}/user/workspaces`;
    const second = `${BASE}/user/workspaces?page=2`;
    const item = (slug: string) => ({
      type: 'workspace_access',
      administrator: false,
      workspace: { slug, uuid: `{${slug}}`, type: 'workspace_base' },
    });
    const { instance, requests } = client({
      [first]: {
        body: { values: [item('one'), { workspace: { slug: 'no-uuid' } }], next: second },
      },
      [second]: { body: { values: [item('two')] } },
    });
    const page = await instance.listWorkspaces();
    expect(page.items).toEqual([
      { slug: 'one', uuid: '{one}' },
      { slug: 'two', uuid: '{two}' },
    ]);
    expect(requests.map((r) => r.url)).toEqual([first, second]);
  });

  it('queries authored PRs per workspace with encoded path segments and the repo from the payload', async () => {
    const url = `${BASE}/workspaces/my%20ws%2Fx/pullrequests/%7Bme-uuid%7D?state=OPEN&pagelen=50`;
    const { instance, requests } = client({
      [url]: {
        body: {
          values: [
            {
              id: 3,
              updated_on: 't',
              destination: { repository: { full_name: 'other/lib' }, branch: { name: 'main' } },
            },
          ],
        },
      },
    });
    const page = await instance.listAuthoredPullRequests('my ws/x', '{me-uuid}');
    expect(requests.map((r) => r.url)).toEqual([url]);
    expect(page.items[0]?.destinationRepo).toEqual({ workspace: 'other', slug: 'lib' });
  });

  it('refuses a next link that leaves the Bitbucket host when listing workspaces', async () => {
    const { instance } = client({
      [`${BASE}/user/workspaces`]: {
        body: { values: [], next: 'https://evil.example/2.0/user/workspaces?page=2' },
      },
    });
    expect(await kindOf(instance.listWorkspaces())).toBe('blockedUrl');
  });

  it('fetches one PR including its reviewers', async () => {
    const { instance, requests } = client({
      [`${BASE}/repositories/ws/repo/pullrequests/9`]: {
        body: { id: 9, updated_on: 't', reviewers: [{ uuid: '{r}', display_name: 'Rob' }] },
      },
    });
    const pr = await instance.getPullRequest(REPO, 9);
    expect(pr?.reviewers).toEqual([{ uuid: '{r}', displayName: 'Rob' }]);
    expect(requests).toHaveLength(1);
  });

  it('reads the conflict state from the mergeability checks endpoint', async () => {
    const url = `${BASE}/repositories/ws/repo/pullrequests/9/mergeability/checks`;
    const { instance, requests } = client({
      [url]: {
        body: {
          values: [{ type: 'git_mergeability_check', status: 'FAILED', reason: 'conflicts' }],
        },
      },
    });
    expect(await instance.getConflictState(REPO, 9)).toBe('conflicts');
    expect(requests.map((r) => r.url)).toEqual([url]);
  });

  it('maps 403 on the workspace list to forbidden', async () => {
    const { instance } = client({ [`${BASE}/user/workspaces`]: { status: 403 } });
    expect(await kindOf(instance.listWorkspaces())).toBe('forbidden');
  });

  it('stops at the comment cap and reports truncation', async () => {
    const first = `${BASE}/repositories/ws/repo/pullrequests/7/comments?pagelen=100`;
    const second = `${first}&page=2`;
    const values = [1, 2, 3].map((id) => ({ id, content: { raw: 'x' } }));
    const { instance, requests } = client(
      {
        [first]: { body: { values, next: second } },
        [second]: { body: { values: [] } },
      },
      { maxComments: 2 },
    );
    const page = await instance.listComments(REPO, 7);
    expect(page.items).toHaveLength(2);
    expect(page.truncated).toBe(true);
    expect(requests).toHaveLength(1);
  });

  it('drops deleted and pending comments when mapping', async () => {
    const url = `${BASE}/repositories/ws/repo/pullrequests/7/comments?pagelen=100`;
    const { instance } = client({
      [url]: {
        body: {
          values: [
            { id: 1, content: { raw: 'keep' } },
            { id: 2, deleted: true, content: { raw: 'gone' } },
            { id: 3, pending: true, content: { raw: 'draft' } },
            { id: 4, content: { raw: 'reply' }, parent: { id: 1 }, resolution: { user: {} } },
          ],
        },
      },
    });
    const page = await instance.listComments(REPO, 7);
    expect(page.items.map((c) => c.id)).toEqual([1, 4]);
    expect(page.items[1]).toMatchObject({ parentId: 1, resolved: true });
  });

  it.each([
    [401, 'auth'],
    [403, 'forbidden'],
    [404, 'notFound'],
    [429, 'rateLimited'],
    [500, 'server'],
    [503, 'server'],
    [302, 'badResponse'],
    [418, 'badResponse'],
  ])('maps HTTP %i to %s', async (status, kind) => {
    const { instance } = client({ [`${BASE}/user`]: { status } });
    expect(await kindOf(instance.getCurrentUser())).toBe(kind);
  });

  it('exposes Retry-After on 429', async () => {
    const { instance } = client({
      [`${BASE}/user`]: { status: 429, headers: { 'Retry-After': '42' } },
    });
    await expect(instance.getCurrentUser()).rejects.toMatchObject({
      kind: 'rateLimited',
      retryAfterMs: 42_000,
    });
  });

  it('records near-limit headers from the latest response', async () => {
    const { instance } = client({
      [`${BASE}/user`]: {
        body: { uuid: '{u}' },
        headers: { 'X-RateLimit-NearLimit': 'true', 'X-RateLimit-Limit': '1000' },
      },
    });
    await instance.getCurrentUser();
    expect(instance.lastRateLimit).toEqual({ nearLimit: true, limit: 1000 });
  });

  it('maps transport failures to network errors without leaking credentials', async () => {
    const { instance } = client({
      [`${BASE}/user`]: { fail: new Error(`connect failed for Basic ${SECRET}`) },
    });
    const error = await instance.getCurrentUser().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).kind).toBe('network');
    expect((error as ApiError).message).not.toContain(SECRET);
  });

  it('times out slow requests', async () => {
    vi.useFakeTimers();
    const slow = async (req: { signal: AbortSignal }): Promise<never> =>
      new Promise((_resolve, reject) => {
        req.signal.addEventListener('abort', () => reject(new Error('aborted')));
      });
    const instance = new BitbucketClient({
      getAuthorization: async () => 'Bearer x',
      transport: slow,
      timeoutMs: 1000,
    });
    const result = instance.getCurrentUser().catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(1001);
    expect((await result) as ApiError).toMatchObject({ kind: 'timeout' });
  });

  it('honours an external abort signal', async () => {
    const controller = new AbortController();
    const instance = new BitbucketClient({
      getAuthorization: async () => 'Bearer x',
      transport: (req) =>
        new Promise((_resolve, reject) => {
          req.signal.addEventListener('abort', () => reject(new Error('aborted')));
        }),
    });
    const result = instance.getCurrentUser(controller.signal).catch((e: unknown) => e);
    controller.abort();
    expect(await result).toMatchObject({ kind: 'aborted' });
  });

  it('fails with auth when signed out, without any request', async () => {
    const mock = mockTransport({});
    const instance = new BitbucketClient({
      getAuthorization: async () => undefined,
      transport: mock.transport,
    });
    expect(await kindOf(instance.getCurrentUser())).toBe('auth');
    expect(mock.requests).toHaveLength(0);
  });

  it('refuses a `next` link that points to another host (no credential leak)', async () => {
    const first = `${BASE}/repositories/ws/repo/pullrequests?state=OPEN&pagelen=50`;
    const { instance, requests } = client({
      [first]: { body: { values: [], next: 'https://evil.example.com/steal' } },
    });
    expect(await kindOf(instance.listOpenPullRequests(REPO))).toBe('blockedUrl');
    expect(requests).toHaveLength(1);
  });

  it('rejects malformed list payloads', async () => {
    const { instance } = client({
      [`${BASE}/repositories/ws/repo/pullrequests?state=OPEN&pagelen=50`]: { body: { nope: 1 } },
    });
    expect(await kindOf(instance.listOpenPullRequests(REPO))).toBe('badResponse');
  });

  it('encodes workspace and slug path segments', async () => {
    const { instance, requests } = client(() => ({ body: { values: [] } }));
    await instance.listOpenPullRequests({ workspace: 'a b', slug: 'c/d' });
    expect(requests[0]?.url).toContain('/repositories/a%20b/c%2Fd/pullrequests');
  });
});

describe('assertAllowedUrl', () => {
  it('allows only https api.bitbucket.org', () => {
    expect(() => assertAllowedUrl(`${BASE}/user`)).not.toThrow();
    for (const bad of [
      'http://api.bitbucket.org/2.0/user',
      'https://bitbucket.org/x',
      'https://api.bitbucket.org.evil.com/x',
      'https://api.bitbucket.org:8443/x',
      'not a url',
    ]) {
      expect(() => assertAllowedUrl(bad)).toThrow(ApiError);
    }
  });
});

describe('parseRetryAfter', () => {
  it('parses seconds and HTTP dates', () => {
    expect(parseRetryAfter('120')).toBe(120_000);
    expect(parseRetryAfter(null)).toBeUndefined();
    expect(parseRetryAfter('garbage')).toBeUndefined();
    const now = Date.parse('2026-11-30T00:00:00Z');
    expect(parseRetryAfter('Mon, 30 Nov 2026 00:00:30 GMT', now)).toBe(30_000);
  });
});
