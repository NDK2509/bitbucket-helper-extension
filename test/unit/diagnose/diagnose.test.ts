import { describe, expect, it } from 'vitest';
import { ApiError } from '../../../src/api/errors';
import type { PullRequest, RepoRef } from '../../../src/api/types';
import { closeSlugs, runDiagnostics } from '../../../src/diagnose/diagnose';
import type { DiagnoseClient } from '../../../src/diagnose/diagnose';
import { ALICE, ME, makePr } from '../helpers';

const REPO: RepoRef = { workspace: 'xtremedesign', slug: 'customer-app' };
const MINE = { ...ME, uuid: '{me-uuid}' };
const INPUT = {
  repositories: [REPO],
  includeRoles: ['author', 'reviewer'] as ('author' | 'reviewer')[],
  discoveryMode: 'both',
};

function omitReviewers(pr: PullRequest): PullRequest {
  const copy = { ...pr };
  delete copy.reviewers;
  return copy;
}

function fakeClient(over: Partial<DiagnoseClient> = {}): DiagnoseClient {
  return {
    getCurrentUser: async () => MINE,
    getRepository: async (repo) => ({ fullName: `${repo.workspace}/${repo.slug}` }),
    listOpenPullRequests: async () => ({ items: [], truncated: false }),
    getPullRequest: async () => undefined,
    listWorkspaces: async () => ({
      items: [{ slug: 'xtremed-inc', uuid: '{w}' }],
      truncated: false,
    }),
    ...over,
  };
}

const report = async (client: DiagnoseClient, input = INPUT): Promise<string> =>
  (await runDiagnostics(client, input)).join('\n');

describe('runDiagnostics', () => {
  it('reports the role decision per PR, including the reviewer found via lookup', async () => {
    const mine = omitReviewers(makePr(253, { author: ALICE }));
    const text = await report(
      fakeClient({
        listOpenPullRequests: async () => ({
          items: [
            mine,
            omitReviewers(makePr(260, { author: ALICE })),
            makePr(254, { author: ALICE, reviewers: [ALICE] }),
            makePr(255, { author: { ...ME, uuid: '{ME-UUID}' } }),
          ],
          truncated: false,
        }),
        getPullRequest: async (_repo, id) =>
          // The lookup payload spells my uuid without braces.
          makePr(id, {
            author: ALICE,
            reviewers: id === 253 ? [{ ...ME, uuid: 'ME-UUID' }] : [ALICE],
          }),
      }),
    );
    expect(text).toContain('Signed in as: Me Myself');
    expect(text).toContain('GET repository: ok (canonical name xtremedesign/customer-app)');
    expect(text).toContain('GET pullrequests?state=OPEN: ok, 4 open PR(s)');
    expect(text).toContain('#253: role=reviewer (found by PR lookup');
    expect(text).toContain('#260: not mine (PR lookup: 1 reviewer(s): Alice; none is me)');
    expect(text).toContain(
      '#254: not mine (the list payload has 1 reviewer(s): Alice; none is me)',
    );
    expect(text).toContain('#255: role=author');
  });

  it('flags a role excluded by includeRoles', async () => {
    const text = await report(
      fakeClient({
        listOpenPullRequests: async () => ({
          items: [makePr(1, { author: MINE })],
          truncated: false,
        }),
      }),
      { ...INPUT, includeRoles: ['reviewer'] },
    );
    expect(text).toContain('#1: role=author [hidden: role excluded by bitbucketPr.includeRoles]');
  });

  it('on 404 explains slugs and lists the visible workspaces with close matches', async () => {
    const notFound = async (): Promise<never> => {
      throw new ApiError('notFound', 'Not found (404).', 404);
    };
    const text = await report(
      fakeClient({
        getRepository: notFound,
        listOpenPullRequests: notFound,
        listWorkspaces: async () => ({
          items: [
            { slug: 'xtremed-inc', uuid: '{1}' },
            { slug: 'xtreme-design', uuid: '{2}' },
          ],
          truncated: false,
        }),
      }),
    );
    expect(text).toContain('GET repository: FAILED notFound (HTTP 404)');
    expect(text).toContain(
      'Workspaces visible to this token (GET /user/workspaces): 2 - xtremed-inc, xtreme-design',
    );
    expect(text).toContain('Workspace "xtremedesign" is not among the workspaces visible');
    expect(text).toContain('Did you mean: xtreme-design?');
    expect(text).toContain('bitbucket.org/<workspace>/<repo>');
  });

  it('says the repo slug is probably wrong when the workspace is visible', async () => {
    const notFound = async (): Promise<never> => {
      throw new ApiError('notFound', 'Not found (404).', 404);
    };
    const text = await report(
      fakeClient({
        getRepository: notFound,
        listOpenPullRequests: notFound,
        listWorkspaces: async () => ({
          items: [{ slug: 'XtremeDesign', uuid: '{1}' }],
          truncated: false,
        }),
      }),
    );
    expect(text).toContain('repository slug "customer-app" is probably wrong');
  });

  it('reports a 403 with the missing scope, and a forbidden workspace list', async () => {
    const forbidden = async (): Promise<never> => {
      throw new ApiError('forbidden', 'Access denied (403).', 403);
    };
    const text = await report(
      fakeClient({ listOpenPullRequests: forbidden, listWorkspaces: forbidden }),
    );
    expect(text).toContain('GET pullrequests?state=OPEN: FAILED forbidden (HTTP 403)');
    expect(text).toContain('The token needs read:pullrequest:bitbucket.');
    expect(text).toContain('lacks read:workspace:bitbucket');
  });

  it('stops after a rejected sign-in and never prints credentials', async () => {
    const lines = await runDiagnostics(
      fakeClient({
        getCurrentUser: async () => {
          throw new ApiError(
            'auth',
            'Bitbucket rejected the credentials (401). Sign in again.',
            401,
          );
        },
      }),
      INPUT,
    );
    expect(lines.join('\n')).toContain('GET /user: FAILED auth (HTTP 401)');
    expect(lines.join('\n')).not.toContain('GET repository');
  });

  it('notes that mode auto ignores the configured repositories', async () => {
    expect(await report(fakeClient(), { ...INPUT, discoveryMode: 'auto' })).toContain(
      'mode "auto" ignores bitbucketPr.repositories',
    );
  });

  it('warns when none of the listed PRs is mine', async () => {
    const text = await report(
      fakeClient({
        listOpenPullRequests: async () => ({
          items: [makePr(1, { author: ALICE, reviewers: [ALICE] })],
          truncated: false,
        }),
      }),
    );
    expect(text).toContain('None of the 1 open PR(s) is yours');
  });
});

describe('closeSlugs', () => {
  it('matches ignoring case and punctuation', () => {
    expect(closeSlugs('xtreme-design', ['XtremeDesign', 'other'])).toEqual(['XtremeDesign']);
    expect(closeSlugs('', ['a'])).toEqual([]);
    expect(closeSlugs('acme', ['zzz'])).toEqual([]);
  });
});
