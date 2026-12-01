import { describe, expect, it } from 'vitest';
import { mapComment, mapPullRequest, mapWorkspaceAccess } from '../../../src/api/mappers';

describe('mapPullRequest', () => {
  const base = {
    id: 12,
    title: 'Fix it',
    state: 'OPEN',
    updated_on: '2026-11-30T10:00:00Z',
    created_on: '2026-11-29T10:00:00Z',
    comment_count: 3,
    task_count: 1,
    author: { uuid: '{a}', display_name: 'Ann' },
    reviewers: [{ uuid: '{r}', display_name: 'Rob' }, { nope: true }],
    source: { branch: { name: 'feat' } },
    destination: { branch: { name: 'main' } },
    links: { html: { href: 'https://bitbucket.org/ws/repo/pull-requests/12' } },
  };

  it('maps the fields the extension needs', () => {
    expect(mapPullRequest({ ...base, description: 'Claude-Session: x' })).toMatchObject({
      id: 12,
      description: 'Claude-Session: x',
      commentCount: 3,
      taskCount: 1,
      sourceBranch: 'feat',
      destinationBranch: 'main',
      author: { uuid: '{a}', displayName: 'Ann' },
      reviewers: [{ uuid: '{r}', displayName: 'Rob' }],
      htmlUrl: 'https://bitbucket.org/ws/repo/pull-requests/12',
    });
  });

  it('leaves reviewers undefined when the payload has none (list responses omit them)', () => {
    expect(mapPullRequest({ ...base, reviewers: undefined })?.reviewers).toBeUndefined();
    expect(mapPullRequest({ ...base, reviewers: [] })?.reviewers).toEqual([]);
  });

  it('reads the destination repository from full_name and rejects malformed values', () => {
    const repo = (full_name: unknown) =>
      mapPullRequest({ ...base, destination: { repository: { full_name } } })?.destinationRepo;
    expect(repo('ws/repo')).toEqual({ workspace: 'ws', slug: 'repo' });
    for (const bad of ['norepo', 'a/b/c', '/x', 'x/', 5, undefined]) {
      expect(repo(bad)).toBeUndefined();
    }
  });

  it('falls back to summary.raw when description is absent', () => {
    expect(mapPullRequest({ ...base, summary: { raw: 'from summary' } })?.description).toBe(
      'from summary',
    );
  });

  it('returns undefined for unusable payloads', () => {
    expect(mapPullRequest(null)).toBeUndefined();
    expect(mapPullRequest({ title: 'no id' })).toBeUndefined();
  });
});

describe('mapComment', () => {
  it('uses inline.to, falling back to inline.from', () => {
    const inline = (extra: object) =>
      mapComment({ id: 1, content: { raw: 'x' }, inline: { path: 'a.ts', ...extra } })?.inline;
    expect(inline({ to: 5, from: 3 })).toEqual({ path: 'a.ts', line: 5 });
    expect(inline({ from: 3, to: null })).toEqual({ path: 'a.ts', line: 3 });
    expect(inline({})).toEqual({ path: 'a.ts' });
  });
});

describe('mapWorkspaceAccess', () => {
  it('needs both slug and uuid', () => {
    expect(mapWorkspaceAccess({ workspace: { slug: 's', uuid: '{u}' } })).toEqual({
      slug: 's',
      uuid: '{u}',
    });
    expect(mapWorkspaceAccess({ workspace: { slug: 's' } })).toBeUndefined();
    expect(mapWorkspaceAccess({ workspace: { slug: '', uuid: '{u}' } })).toBeUndefined();
    expect(mapWorkspaceAccess(null)).toBeUndefined();
  });
});

describe('mapUser via mapPullRequest', () => {
  it('keeps the account id next to the uuid, and uses it as uuid only when there is none', () => {
    const pr = mapPullRequest({
      id: 1,
      updated_on: '2026-11-01T00:00:00Z',
      author: { uuid: '{a}', account_id: '1:a', display_name: 'A' },
      reviewers: [{ account_id: '1:b', display_name: 'B' }],
    });
    expect(pr?.author).toEqual({ uuid: '{a}', accountId: '1:a', displayName: 'A' });
    expect(pr?.reviewers).toEqual([{ uuid: '1:b', accountId: '1:b', displayName: 'B' }]);
  });
});
