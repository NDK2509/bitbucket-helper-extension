import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { DiscoveryStatus, RepoSnapshot, SourceReport } from '../../../src/poll/pollEngine';
import { buildTree, contextValueOf } from '../../../src/views/treeModel';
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

describe('buildTree status dots', () => {
  const READY = {
    ready: true,
    missingRequired: [],
    requiredApproved: ['Rikai.Thoan'],
    anyOfApproved: [],
    missingAnyOf: [],
    approvals: 2,
    approvalsNeeded: 2,
    moreApprovalsNeeded: 0,
    approverIds: ['bob', 'rikai'],
    changesRequestedBy: [],
    unmatched: [],
  };
  const RULE = { minApprovals: 2, requiredApprovers: ['Rikai.Thoan'], anyOf: [] };
  const prNode = (nodes: TreeNode[]) => find(nodes, (n) => n.type === 'pr');
  const withExtra = (
    extra: object,
    over: Partial<TreeModelInput> = {},
    role: 'author' | 'reviewer' = 'author',
    comments: ReturnType<typeof makeComment>[] = [],
  ) =>
    prNode(
      buildTree(input({ snapshots: [snapshot([{ id: 1, role, extra, comments }])], ...over })),
    );
  const tooltipFirstLines = (node: TreeNode | undefined) => (node?.tooltip ?? '').split('\n');

  it('marks unread co-worker comments red on my own PR and explains it in the tooltip', () => {
    const node = withExtra(
      {},
      { read: { isPrUnread: () => false, isCommentUnread: () => true } },
      'author',
      [makeComment(10), makeComment(11)],
    );
    expect(node).toMatchObject({ status: 'red' });
    expect(tooltipFirstLines(node)).toContain('Red dot - 2 unread comments');
  });

  it('clears the dot once everything is read', () => {
    expect(withExtra({})).not.toHaveProperty('status');
  });

  it('marks a PR I approved green, and one I have not reviewed yet yellow', () => {
    const approved = withExtra({ review: 'approved' }, {}, 'reviewer');
    expect(approved).toMatchObject({ status: 'green' });
    expect(tooltipFirstLines(approved)).toContain('Green dot - you approved this PR');
    const pending = withExtra({ review: 'pending' }, {}, 'reviewer');
    expect(pending).toMatchObject({ status: 'yellow' });
    expect(tooltipFirstLines(pending)).toContain('Yellow dot - awaiting your review');
  });

  describe('reviewer PR I approved (the #260 screenshot)', () => {
    const RIKAI = { uuid: '{rikai}', displayName: 'RIKAI.Thoan' };
    const mineRead = makeComment(1, {
      author: ME,
      createdOn: '2026-11-20T09:59:00.000000+00:00',
      text: 'I have reviewed it, and it works well',
    });
    const theirs = (createdOn: string) =>
      makeComment(2, { author: RIKAI, createdOn, text: 'Looks good. No issues found. Approved' });
    // Only the other reviewer's comment is unread; mine is read (the store never marks it unread).
    const onlyTheirsUnread: Partial<TreeModelInput> = {
      read: { isPrUnread: () => false, isCommentUnread: (_k, id) => id === 2 },
    };
    const reviewed = (
      createdOn: string,
      review: string | null = 'approved',
      over = onlyTheirsUnread,
      role: 'author' | 'reviewer' = 'reviewer',
    ) => withExtra(review ? { review } : {}, over, role, [mineRead, theirs(createdOn)]);

    it('is green when the other reviewer commented before or after my approval', () => {
      for (const createdOn of ['2026-11-20T09:00:00+00:00', '2026-11-20T11:00:00+00:00']) {
        const node = reviewed(createdOn);
        expect(node).toMatchObject({ status: 'green' });
        expect(tooltipFirstLines(node)).toContain(
          'Green dot - you approved; 1 unread comment not counted',
        );
        expect((node as { accessibilityLabel: string }).accessibilityLabel).toBe(
          '#1 PR 1, you approved; 1 unread comment not counted',
        );
      }
    });

    it('is green for a PR that is still unseen', () => {
      const node = reviewed('2026-11-20T09:00:00+00:00', 'approved', {
        read: { isPrUnread: () => true, isCommentUnread: (_k, id) => id === 2 },
      });
      expect(node).toMatchObject({ status: 'green' });
    });

    it('keeps the unread comment unread in the tree, the PR description and the counts', () => {
      const node = reviewed('2026-11-20T09:00:00+00:00');
      expect(node?.description).toContain('● 1 new');
      expect(
        find(node ? [node] : [], (n) => n.type === 'thread' && n.commentIds[0] === 2),
      ).toMatchObject({ unread: true });
      expect(
        find(node ? [node] : [], (n) => n.type === 'thread' && n.commentIds[0] === 1),
      ).toMatchObject({ unread: false });
    });

    it('is red for the same unread comment when I only asked for changes', () => {
      const node = reviewed('2026-11-20T09:00:00+00:00', 'changesRequested');
      expect(tooltipFirstLines(node)).toContain('Red dot - 1 unread comment');
    });

    it('is red and explained when my review state is unknown', () => {
      const node = reviewed('2026-11-20T09:00:00+00:00', null);
      expect(node).toMatchObject({ status: 'red' });
      expect(node?.tooltip).toContain('Review status not loaded yet (if you approved');
      expect(withExtra({}, {}, 'reviewer')?.tooltip).toContain('Review status not loaded yet');
    });

    it('does not apply to PRs I authored: any unread co-worker comment stays red', () => {
      const node = reviewed('2026-11-20T09:00:00+00:00', 'approved', onlyTheirsUnread, 'author');
      expect(node).toMatchObject({ status: 'red' });
      expect(tooltipFirstLines(node)).toContain('Red dot - 1 unread comment');
    });
  });

  it('marks an unseen PR yellow', () => {
    const node = withExtra({}, { read: { isPrUnread: () => true, isCommentUnread: () => false } });
    expect(node).toMatchObject({ status: 'yellow' });
    expect(tooltipFirstLines(node)).toContain('Yellow dot - new pull request');
  });

  it('marks a conflicting authored PR yellow and a merge-ready one green', () => {
    const conflicted = withExtra({ conflict: 'conflicts' });
    expect(conflicted).toMatchObject({ status: 'yellow' });
    expect(tooltipFirstLines(conflicted)).toContain('Yellow dot - merge conflict');
    const green = withExtra({ mergeReadiness: READY, conflict: 'clean' });
    expect(green).toMatchObject({ status: 'green' });
    expect(tooltipFirstLines(green)).toContain(
      'Green dot - ready to merge: approved by Rikai.Thoan and 1 other',
    );
    expect(tooltipFirstLines(green)).toContain('Based on approvals and conflicts only');
    const blocked = withExtra({ mergeReadiness: READY, conflict: 'conflicts' });
    expect(blocked).toMatchObject({ status: 'yellow' });
    expect(blocked?.tooltip).not.toContain('ready to merge:');
  });

  it('never goes green for a draft or on unknown conflict state or unknown approvals', () => {
    const merge = { mergeReadiness: READY, conflict: 'clean' };
    expect(withExtra(merge, {}, 'author')).toHaveProperty('status', 'green');
    expect(withExtra({ ...merge, conflict: undefined })).not.toHaveProperty('status');
    expect(withExtra({ conflict: 'clean' })).not.toHaveProperty('status');
    const draft = prNode(
      buildTree(
        input({
          snapshots: [
            {
              ...snapshot([{ id: 1, role: 'author', extra: merge }]),
              prs: [
                {
                  ...snapshot([{ id: 1, role: 'author', extra: merge }]).prs[0]!,
                  pr: makePr(1, { draft: true }),
                },
              ],
            },
          ],
        }),
      ),
    );
    expect(draft).not.toHaveProperty('status');
  });

  it('says when merge data is missing, only when the rule is on', () => {
    expect(withExtra({ mergeRule: RULE })?.tooltip).toContain('Merge status not loaded yet');
    expect(withExtra({})?.tooltip).not.toContain('not loaded');
  });

  it('states the rule in the tooltip and offers "change rule" only where a rule applies', () => {
    const node = withExtra({ mergeRule: RULE, mergeReadiness: READY, conflict: 'clean' });
    expect(node?.tooltip).toContain('Rule: 2 approvals incl. Rikai.Thoan');
    expect(node).toMatchObject({
      tooltipCommand: { commandId: 'bitbucket-pr.configureMergeRules', label: 'change rule' },
    });
    expect(withExtra({})).not.toHaveProperty('tooltipCommand');
    expect(withExtra({ mergeRule: RULE }, { statusDotsEnabled: false })).not.toHaveProperty(
      'tooltipCommand',
    );
    expect(withExtra({ review: 'pending' }, {}, 'reviewer')).not.toHaveProperty('tooltipCommand');
  });

  it('shows one warning row for rule problems that opens the rule editor', () => {
    const row = (over: Partial<TreeModelInput>) =>
      find(buildTree(input(over)), (n) => n.id === 'status:mergeRule');
    expect(row({ mergeRuleIssues: ['A is wrong', 'B is wrong'] })).toMatchObject({
      type: 'status',
      icon: 'warning',
      label: 'Merge-ready rule needs attention (2)',
      description: 'A is wrong',
      commandId: 'bitbucket-pr.configureMergeRules',
    });
    expect(row({ mergeRuleIssues: ['A is wrong', 'B is wrong'] })?.tooltip).toContain('B is wrong');
    expect(row({ mergeRuleIssues: [] })).toBeUndefined();
    expect(row({})).toBeUndefined();
    expect(row({ mergeRuleIssues: ['A'], statusDotsEnabled: false })).toBeUndefined();
  });

  it('shows no dot and no status text when dots are off', () => {
    const node = withExtra(
      { review: 'pending' },
      { statusDotsEnabled: false, read: { isPrUnread: () => true, isCommentUnread: () => true } },
      'reviewer',
      [makeComment(10)],
    );
    expect(node).not.toHaveProperty('status');
    expect(node?.tooltip).not.toContain('dot');
    expect(node?.tooltip).not.toContain('Review status');
    expect((node as { accessibilityLabel: string }).accessibilityLabel).toBe('#1 PR 1');
  });

  it('gives screen readers the title and the reasons without colour words', () => {
    const node = withExtra(
      { conflict: 'conflicts' },
      { read: { isPrUnread: () => false, isCommentUnread: () => true } },
      'author',
      [makeComment(10), makeComment(11)],
    ) as { accessibilityLabel: string };
    expect(node.accessibilityLabel).toBe('#1 PR 1, 2 unread comments, merge conflict');
  });

  it('renders a hostile title as one line of plain text', () => {
    const node = buildTree(
      input({
        snapshots: [
          {
            ...snapshot([{ id: 1, role: 'author' }]),
            prs: [
              {
                ...snapshot([{ id: 1, role: 'author' }]).prs[0]!,
                pr: makePr(1, { title: '[x](command:evil)\n# h' }),
              },
            ],
          },
        ],
      }),
    );
    expect(prNode(node)?.label).not.toContain('\n');
  });
});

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

  it('lists threads and replies newest first (created date, descending)', () => {
    const comments = [
      makeComment(1, { createdOn: '2026-11-02T10:00:00Z' }),
      makeComment(2, { createdOn: '2026-11-04T10:00:00Z' }),
      makeComment(3, { createdOn: '2026-11-03T10:00:00Z' }),
      makeComment(4, { parentId: 3, createdOn: '2026-11-03T11:00:00Z' }),
      makeComment(5, { parentId: 3, createdOn: '2026-11-03T12:00:00Z' }),
    ];
    const nodes = buildTree(
      input({ snapshots: [snapshot([{ id: 1, role: 'author', comments }])] }),
    );
    const group = nodes.find((x) => x.type === 'group') as TreeNode;
    const threads = find2(group).filter((x) => x.type === 'thread');
    expect(threads.map((t) => (t.type === 'thread' ? t.commentIds[0] : 0))).toEqual([2, 3, 1]);
    const replies = (threads[1]?.children ?? []).map((r) =>
      r.type === 'reply' ? r.commentIds[0] : 0,
    );
    expect(replies).toEqual([5, 4]);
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

describe('buildTree comment attachments', () => {
  const comments = [
    makeComment(1, { text: 'First', inline: { path: 'a.ts', line: 3 } }),
    makeComment(2, { text: 'Reply', parentId: 1 }),
    makeComment(3, { text: 'Second', resolved: true }),
    makeComment(4, { text: 'Third' }),
  ];
  const snapshots = [snapshot([{ id: 1, role: 'author', comments }])];
  const attachedIds = (...ids: number[]) => ({
    attachments: { isAttached: (_prKey: string, id: number) => ids.includes(id) },
  });
  const pr = (nodes: TreeNode[]) =>
    find(nodes, (n) => n.type === 'pr') as Extract<TreeNode, { type: 'pr' }>;
  const thread = (nodes: TreeNode[], root: number) =>
    find(nodes, (n) => n.id === `thread:ws/repo#1:${root}`) as Extract<
      TreeNode,
      { type: 'thread' }
    >;

  it('marks nothing and offers no attachments without an attachment view', () => {
    const nodes = buildTree(input({ snapshots }));
    expect(pr(nodes).attachedCount).toBe(0);
    expect(pr(nodes).description).not.toContain('attached');
    expect(thread(nodes, 1).attached).toBe(false);
    expect(contextValueOf(thread(nodes, 1))).toBe('thread');
  });

  it('shows the attached count on the PR and an Attached marker on each attached thread', () => {
    const nodes = buildTree(input({ snapshots, hideResolved: false, ...attachedIds(1, 4) }));
    expect(pr(nodes).attachedCount).toBe(2);
    expect(pr(nodes).description).toContain('2 attached');
    expect(pr(nodes).tooltip).toContain('2 thread(s) attached');
    expect(thread(nodes, 1).attached).toBe(true);
    expect(thread(nodes, 1).description).toMatch(/^Attached · /);
    expect(thread(nodes, 3).attached).toBe(false);
    expect(thread(nodes, 3).description).not.toContain('Attached');
  });

  it('counts an attached resolved thread and keeps it visible although resolved threads are hidden', () => {
    const nodes = buildTree(input({ snapshots, hideResolved: true, ...attachedIds(3) }));
    expect(thread(nodes, 3)?.resolved).toBe(true);
    expect(thread(nodes, 3)?.description).toContain('resolved');
    expect(pr(nodes).attachedCount).toBe(1);
    const without = buildTree(input({ snapshots, hideResolved: true }));
    expect(thread(without, 3)).toBeUndefined();
  });

  it('ignores attached ids that match no thread (stale)', () => {
    const nodes = buildTree(input({ snapshots, ...attachedIds(999, 2) })); // 2 is a reply
    expect(pr(nodes).attachedCount).toBe(0);
  });

  it('derives the context values the menus match on', () => {
    const nodes = buildTree(
      input({ snapshots, isLinked: () => true, hideResolved: false, ...attachedIds(1) }),
    );
    expect(contextValueOf(pr(nodes))).toBe('prLinkedAttached');
    expect(contextValueOf(thread(nodes, 1))).toBe('threadAttached');
    expect(contextValueOf(thread(nodes, 4))).toBe('thread');
    const reply = find(nodes, (n) => n.type === 'reply');
    expect(contextValueOf(reply as TreeNode)).toBe('reply');
    const plain = buildTree(input({ snapshots }));
    expect(contextValueOf(pr(plain))).toBe('pr');
    expect(contextValueOf(pr(buildTree(input({ snapshots, isLinked: () => true }))))).toBe(
      'prLinked',
    );
    expect(contextValueOf(pr(buildTree(input({ snapshots, ...attachedIds(4) }))))).toBe(
      'prAttached',
    );
    expect(contextValueOf(find(plain, (n) => n.type === 'group') as TreeNode)).toBe('group');
    const loading = buildTree(input({ polledOnce: false }));
    expect(contextValueOf(loading[0] as TreeNode)).toBeUndefined();
  });

  it('keeps the menu `when` regexes consistent with the context values', () => {
    const menus = JSON.parse(
      fs.readFileSync(path.resolve(__dirname, '../../../package.json'), 'utf8'),
    ).contributes.menus['view/item/context'] as { command: string; when: string }[];
    const values = [
      'pr',
      'prLinked',
      'prAttached',
      'prLinkedAttached',
      'thread',
      'threadAttached',
      'reply',
    ];
    const matches = (command: string, value: string): boolean =>
      menus
        .filter((m) => m.command === command)
        .some((m) => {
          const when = m.when.replace('view == bitbucketPr.pullRequests && ', '');
          const equals = /^viewItem == (\w+)$/.exec(when);
          if (equals) {
            return equals[1] === value;
          }
          const regex = /^viewItem =~ \/(.+)\/$/.exec(when);
          return regex ? new RegExp(regex[1] as string).test(value) : false;
        });
    const where = (command: string) => values.filter((v) => matches(command, v));
    expect(where('bitbucket-pr.attachComment')).toEqual(['thread']);
    expect(where('bitbucket-pr.detachComment')).toEqual(['threadAttached']);
    expect(where('bitbucket-pr.clearAttachments')).toEqual(['prAttached', 'prLinkedAttached']);
    expect(where('bitbucket-pr.sendAttachedToClaude')).toEqual([
      'pr',
      'prLinked',
      'prAttached',
      'prLinkedAttached',
    ]);
    expect(where('bitbucket-pr.attachAllUnresolved')).toEqual([
      'pr',
      'prLinked',
      'prAttached',
      'prLinkedAttached',
    ]);
    const inlineSend = menus.find(
      (m) => m.command === 'bitbucket-pr.sendAttachedToClaude' && m.when.includes('Attached'),
    );
    expect(inlineSend).toBeDefined();
    // the existing link/unlink and session menus keep matching every PR variant
    expect(where('bitbucket-pr.unlinkSession')).toEqual(['prLinked', 'prLinkedAttached']);
    expect(where('bitbucket-pr.linkSession')).toEqual([
      'pr',
      'prLinked',
      'prAttached',
      'prLinkedAttached',
    ]);
  });
});
