import { describe, expect, it } from 'vitest';
import type { DiscoveryStatus, RepoSnapshot, SourceReport } from '../../../src/poll/pollEngine';
import { buildTree } from '../../../src/views/treeModel';
import type { TreeModelInput, TreeNode } from '../../../src/views/treeModel';
import { ALICE, ME, makeComment, makePr } from '../helpers';

const repo = { workspace: 'ws', slug: 'repo' };

function snapshot(
  prs: {
    id: number;
    role: 'author' | 'reviewer';
    comments?: ReturnType<typeof makeComment>[];
    extra?: object;
  }[],
  extra: Partial<RepoSnapshot> = {},
): RepoSnapshot {
  return {
    repo,
    fetchedAt: new Date(),
    prs: prs.map((p) => ({
      key: `ws/repo#${p.id}`,
      repo,
      role: p.role,
      pr: makePr(p.id, p.role === 'reviewer' ? { author: ALICE, reviewers: [ME] } : {}),
      comments: p.comments ?? [],
      commentsTruncated: false,
      ...(p.extra ?? {}),
    })),
    ...extra,
  };
}

function input(over: Partial<TreeModelInput> = {}): TreeModelInput {
  return {
    signedIn: true,
    hasSources: true,
    polledOnce: true,
    snapshots: [],
    read: { isPrUnread: () => false, isCommentUnread: () => false },
    hideResolved: true,
    isLinked: () => false,
    ...over,
  };
}

const find = (nodes: TreeNode[], pred: (n: TreeNode) => boolean): TreeNode | undefined =>
  nodes.flatMap((n) => [n, ...find2(n)]).find(pred);
const find2 = (n: TreeNode): TreeNode[] => (n.children ?? []).flatMap((c) => [c, ...find2(c)]);

describe('buildTree', () => {
  it('returns nothing when signed out or without repositories (welcome content shows)', () => {
    expect(buildTree(input({ signedIn: false }))).toEqual([]);
    expect(buildTree(input({ hasSources: false }))).toEqual([]);
  });

  it('shows a loading node before the first poll', () => {
    expect(buildTree(input({ polledOnce: false }))[0]).toMatchObject({ id: 'status:loading' });
  });

  it('groups PRs by role with counts', () => {
    const nodes = buildTree(
      input({
        snapshots: [
          snapshot([
            { id: 1, role: 'author' },
            { id: 2, role: 'reviewer' },
            { id: 3, role: 'reviewer' },
          ]),
        ],
      }),
    );
    const groups = nodes.filter((n) => n.type === 'group');
    expect(groups.map((g) => [g.label, g.description, g.children?.length])).toEqual([
      ['Authored by me', '1', 1],
      ['Reviewing', '2', 2],
    ]);
  });

  it('labels PRs and marks new ones in text, not colour alone', () => {
    const nodes = buildTree(
      input({
        snapshots: [
          snapshot([{ id: 1, role: 'author', comments: [makeComment(10), makeComment(11)] }]),
        ],
        read: {
          isPrUnread: () => true,
          isCommentUnread: (_k, id) => id === 10,
        },
      }),
    );
    const pr = find(nodes, (n) => n.type === 'pr');
    expect(pr?.label).toBe('#1 PR 1');
    expect(pr?.description).toContain('● 2 new');
    expect(pr?.description).toContain('feature/1 -> main');
  });

  it('builds threads with file:line or General, replies as children', () => {
    const nodes = buildTree(
      input({
        snapshots: [
          snapshot([
            {
              id: 1,
              role: 'author',
              comments: [
                makeComment(1, { text: 'Inline one', inline: { path: 'src/a.ts', line: 9 } }),
                makeComment(2, { text: 'Reply', parentId: 1, createdOn: '2026-11-02T00:00:50Z' }),
                makeComment(3, { text: 'Global' }),
              ],
            },
          ]),
        ],
      }),
    );
    const inline = find(nodes, (n) => n.type === 'thread' && n.commentIds[0] === 1);
    expect(inline?.label).toBe('Alice: Inline one');
    expect(inline?.description).toContain('src/a.ts:9');
    expect(inline?.children).toHaveLength(1);
    expect(find(nodes, (n) => n.type === 'thread' && n.commentIds[0] === 3)?.description).toBe(
      'General',
    );
  });

  it('hides resolved threads unless they have an unread reply; shows them when the option is off', () => {
    const comments = [
      makeComment(1, { resolved: true }),
      makeComment(2, { parentId: 1, createdOn: '2026-11-02T00:00:50Z' }),
      makeComment(3, { resolved: true, createdOn: '2026-11-02T00:00:10Z' }),
    ];
    const snaps = [snapshot([{ id: 1, role: 'author', comments }])];
    const threadsIn = (n: TreeNode[]) =>
      find2(n.find((x) => x.type === 'group') as TreeNode).filter((x) => x.type === 'thread');

    expect(threadsIn(buildTree(input({ snapshots: snaps })))).toHaveLength(0);
    const withUnreadReply = buildTree(
      input({
        snapshots: snaps,
        read: { isPrUnread: () => false, isCommentUnread: (_k, id) => id === 2 },
      }),
    );
    expect(
      threadsIn(withUnreadReply).map((t) => (t.type === 'thread' ? t.commentIds[0] : 0)),
    ).toEqual([1]);
    expect(threadsIn(buildTree(input({ snapshots: snaps, hideResolved: false })))).toHaveLength(2);
  });

  it('renders comment text as plain single-line text', () => {
    const nodes = buildTree(
      input({
        snapshots: [
          snapshot([
            {
              id: 1,
              role: 'author',
              comments: [makeComment(1, { text: '# Hi\n[x](javascript:1)\u001b[2J' })],
            },
          ]),
        ],
      }),
    );
    const thread = find(nodes, (n) => n.type === 'thread');
    expect(thread?.label).not.toContain('\n');
    expect(thread?.label).not.toContain('\u001b');
  });

  it('adds an error node for a failing repository and keeps its last PRs', () => {
    const nodes = buildTree(
      input({
        snapshots: [
          snapshot([{ id: 1, role: 'author' }], { error: { kind: 'notFound', message: 'nf' } }),
        ],
      }),
    );
    expect(nodes[0]).toMatchObject({
      type: 'status',
      label: 'ws/repo: not found',
      commandId: 'bitbucket-pr.diagnose',
    });
    expect(find(nodes, (n) => n.type === 'pr')).toBeDefined();
  });

  it('names the HTTP status and a slug hint on a 404 repository node', () => {
    const nodes = buildTree(
      input({
        snapshots: [
          snapshot([], { error: { kind: 'notFound', message: 'Not found (404).', status: 404 } }),
        ],
        sourceReports: [
          {
            scope: 'ws/repo',
            kind: 'repo',
            outcome: 'notFound',
            httpStatus: 404,
            listed: 0,
            asAuthor: 0,
            asReviewer: 0,
            needsLookup: 0,
            filteredOut: 0,
            lookups: 0,
            lookupFailures: 0,
          },
        ],
      }),
    );
    expect(nodes[0]).toMatchObject({
      label: 'ws/repo: not found (HTTP 404)',
      description: expect.stringContaining('bitbucket.org/<slug>/<repo>'),
    });
    expect(find(nodes, (n) => n.id === 'status:empty')).toBeUndefined();
  });

  it('explains an empty result: PRs were listed but none is mine', () => {
    const report = (listed: number): SourceReport => ({
      scope: 'ws/repo',
      kind: 'repo',
      outcome: 'ok',
      listed,
      asAuthor: 0,
      asReviewer: 0,
      needsLookup: 0,
      filteredOut: listed,
      lookups: 0,
      lookupFailures: 0,
    });
    const three = buildTree(input({ snapshots: [snapshot([])], sourceReports: [report(3)] }));
    expect(find(three, (n) => n.id === 'status:empty')).toMatchObject({
      label: '3 open pull request(s) found, none where you are author or reviewer',
      commandId: 'bitbucket-pr.diagnose',
    });
    const none = buildTree(input({ snapshots: [snapshot([])], sourceReports: [report(0)] }));
    expect(find(none, (n) => n.id === 'status:empty')?.label).toContain('No open pull requests');
    const shown = buildTree(
      input({ snapshots: [snapshot([{ id: 1, role: 'author' }])], sourceReports: [report(3)] }),
    );
    expect(find(shown, (n) => n.id === 'status:empty')).toBeUndefined();
  });

  it('shows a problem node with a sign-in action for auth failures', () => {
    const nodes = buildTree(
      input({ problem: { kind: 'auth', message: 'Sign-in failed or expired' } }),
    );
    expect(nodes[0]).toMatchObject({ type: 'status', commandId: 'bitbucket-pr.signIn' });
  });

  it('shows the linked Claude session title in the description and tooltip', () => {
    const nodes = buildTree(
      input({
        snapshots: [snapshot([{ id: 1, role: 'author' }])],
        isLinked: () => true,
        linkTitle: () => 'Fix the\nlogin redirect',
      }),
    );
    const pr = find(nodes, (n) => n.type === 'pr');
    expect(pr?.description).toContain('Claude: Fix the login redirect');
    expect(pr?.description).not.toContain('session linked');
    expect(pr?.tooltip).toContain('Claude session: Fix the login redirect');
  });

  it('ignores a stale title when the PR is not linked', () => {
    const nodes = buildTree(
      input({ snapshots: [snapshot([{ id: 1, role: 'author' }])], linkTitle: () => 'Old' }),
    );
    const pr = find(nodes, (n) => n.type === 'pr');
    expect(pr?.description).not.toContain('Claude');
    expect(pr?.tooltip).not.toContain('Claude');
  });

  it('flags linked PRs and adds a "more" node for truncated comments', () => {
    const nodes = buildTree(
      input({
        isLinked: () => true,
        snapshots: [snapshot([{ id: 1, role: 'author', extra: { commentsTruncated: true } }])],
      }),
    );
    const pr = find(nodes, (n) => n.type === 'pr');
    expect(pr).toMatchObject({ linked: true });
    expect(pr?.description).toContain('session linked');
    expect(find(nodes, (n) => n.type === 'more')).toBeDefined();
  });

  it('mentions the repository only when several are watched', () => {
    const two = [
      snapshot([{ id: 1, role: 'author' }]),
      { ...snapshot([{ id: 2, role: 'author' }]), repo: { workspace: 'ws', slug: 'other' } },
    ];
    const nodes = buildTree(input({ snapshots: two }));
    expect(find(nodes, (n) => n.type === 'pr')?.description).toContain('ws/repo');
    expect(
      find(
        buildTree(input({ snapshots: [snapshot([{ id: 1, role: 'author' }])] })),
        (n) => n.type === 'pr',
      )?.description,
    ).not.toContain('ws/repo');
  });
});

describe('buildTree discovery and reviewer-check nodes', () => {
  const ids = (nodes: TreeNode[]) => nodes.map((n) => n.id);
  const withPr = [snapshot([{ id: 1, role: 'author' }])];

  it('shows the welcome content only when there are no sources at all', () => {
    expect(buildTree(input({ hasSources: false }))).toEqual([]);
  });

  it('warns about a missing scope with a retry action', () => {
    const nodes = buildTree(
      input({ discovery: { state: 'unavailable', reason: 'missingScope' }, snapshots: withPr }),
    );
    const node = nodes.find((n) => n.id === 'status:discovery');
    expect(node).toMatchObject({
      type: 'status',
      icon: 'warning',
      label: 'Discovery unavailable: missing scope',
      commandId: 'bitbucket-pr.discovery.rescan',
    });
    expect(ids(nodes)).toContain('group:author');
  });

  it('says when the account has no workspaces or all are excluded', () => {
    const active = (workspaceCount: number, queriedCount: number): DiscoveryStatus => ({
      state: 'active',
      workspaceCount,
      queriedCount,
      workspaceErrors: [],
    });
    expect(
      buildTree(input({ discovery: active(0, 0) })).find((n) => n.id === 'status:discovery')?.label,
    ).toBe('No workspaces found for this account');
    expect(
      buildTree(input({ discovery: active(2, 0) })).find((n) => n.id === 'status:discovery')?.label,
    ).toBe('Every workspace is excluded from discovery');
  });

  it('shows one node per failing workspace and a summary that states the authored-only limit', () => {
    const nodes = buildTree(
      input({
        snapshots: withPr,
        discovery: {
          state: 'active',
          workspaceCount: 3,
          queriedCount: 3,
          workspaceErrors: [{ slug: 'locked', kind: 'forbidden', message: 'Access denied (403).' }],
        },
      }),
    );
    expect(nodes.find((n) => n.id === 'status:workspace:locked')?.label).toBe(
      'locked: access denied',
    );
    const summary = nodes.find((n) => n.id === 'status:discovery');
    expect(summary?.label).toBe('Discovery: 3 workspace(s)');
    expect(summary?.description).toContain('reviewer PRs only in watched repositories');
  });

  it('shows nothing about discovery when it is off', () => {
    const nodes = buildTree(
      input({ discovery: { state: 'off', reason: 'disabled' }, snapshots: withPr }),
    );
    expect(ids(nodes).filter((id) => id.startsWith('status:discovery'))).toEqual([]);
  });

  it('surfaces PRs whose reviewer role is still unchecked instead of hiding the gap', () => {
    const nodes = buildTree(input({ unresolvedReviewerChecks: 3, snapshots: withPr }));
    expect(nodes.find((n) => n.id === 'status:reviewerChecks')?.label).toBe(
      '3 pull request(s) not yet checked for your reviewer role',
    );
    expect(
      buildTree(input({ unresolvedReviewerChecks: 0 })).some(
        (n) => n.id === 'status:reviewerChecks',
      ),
    ).toBe(false);
  });
});
