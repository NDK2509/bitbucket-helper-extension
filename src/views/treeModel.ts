import type { PullRequestComment } from '../api/types';
import type {
  DiscoveryStatus,
  PrSnapshot,
  RepoSnapshot,
  Role,
  SourceError,
  SourceErrorKind,
  SourceReport,
} from '../poll/pollEngine';
import { buildThreads } from '../poll/threads';
import type { CommentThread } from '../poll/threads';
import { oneLine } from '../util/text';
import { prStatus, prStatusLines, prStatusReasons } from './prStatus';
import type { PrStatus, PrStatusInput } from './prStatus';

export type ProblemKind = 'auth' | 'rateLimited' | 'offline' | 'other';

export interface PollProblem {
  kind: ProblemKind;
  message: string;
}

export interface TreeNodeBase {
  /** Stable id so VS Code keeps expansion state across refreshes. */
  id: string;
  label: string;
  description?: string;
  tooltip?: string;
  children?: TreeNode[];
}

export type TreeNode =
  | (TreeNodeBase & {
      type: 'status';
      icon: 'info' | 'warning' | 'error' | 'sync';
      commandId?: string;
    })
  | (TreeNodeBase & { type: 'group'; role: Role })
  | (TreeNodeBase & {
      type: 'pr';
      prKey: string;
      unread: boolean;
      linked: boolean;
      /** Threads of this PR attached for the next Claude session. */
      attachedCount: number;
      draft: boolean;
      /** Colour of the status dot; undefined when nothing applies. */
      status?: PrStatus;
      /** Screen-reader text: the title plus the reasons, without colour words. */
      accessibilityLabel: string;
      /** A command offered as a link at the end of the tooltip (the "change rule" footer). */
      tooltipCommand?: { commandId: string; label: string };
      htmlUrl?: string;
    })
  | (TreeNodeBase & {
      type: 'thread';
      prKey: string;
      commentIds: number[];
      unread: boolean;
      resolved: boolean;
      /** Attached for the next Claude session (the whole thread, replies included). */
      attached: boolean;
      htmlUrl?: string;
    })
  | (TreeNodeBase & {
      type: 'reply';
      prKey: string;
      commentIds: number[];
      unread: boolean;
      htmlUrl?: string;
    })
  | (TreeNodeBase & { type: 'more'; prKey: string; htmlUrl?: string });

export interface ReadView {
  isPrUnread(prKey: string): boolean;
  isCommentUnread(prKey: string, commentId: number): boolean;
}

/** Which threads are attached to the next Claude session (by root comment id). */
export interface AttachmentView {
  isAttached(prKey: string, rootCommentId: number): boolean;
}

export interface TreeModelInput {
  signedIn: boolean;
  /** At least one explicit repository is watched, or discovery is enabled. */
  hasSources: boolean;
  polledOnce: boolean;
  snapshots: RepoSnapshot[];
  read: ReadView;
  hideResolved: boolean;
  /** `bitbucketPr.statusDots.enabled`; false renders no dots and no status text. */
  statusDotsEnabled?: boolean;
  /** Problems with the merge-ready rule settings; shown as one warning row that opens the rule editor. */
  mergeRuleIssues?: string[];
  isLinked: (prKey: string) => boolean;
  /** Attached threads; omitted means nothing can be attached. */
  attachments?: AttachmentView;
  /** Title of the linked Claude Code session, when known (manual links made from the picker). */
  linkTitle?: (prKey: string) => string | undefined;
  discovery?: DiscoveryStatus;
  /** Open PRs whose reviewer role has not been determined yet (not shown until it is). */
  unresolvedReviewerChecks?: number;
  /** What each source returned in the last poll (explains an empty result). */
  sourceReports?: SourceReport[];
  problem?: PollProblem;
  lastUpdated?: Date;
}

const GROUPS: { role: Role; label: string }[] = [
  { role: 'author', label: 'Authored by me' },
  { role: 'reviewer', label: 'Reviewing' },
];

function formatTime(date: Date): string {
  return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

const PROBLEM_ACTION: Partial<Record<ProblemKind, { commandId: string }>> = {
  auth: { commandId: 'bitbucket-pr.signIn' },
};

/** Builds the whole tree (small) from poll data, read state and view options. */
export function buildTree(input: TreeModelInput): TreeNode[] {
  if (!input.signedIn || !input.hasSources) {
    return []; // viewsWelcome content covers these states
  }

  const nodes: TreeNode[] = [];

  if (input.problem) {
    const action = PROBLEM_ACTION[input.problem.kind];
    nodes.push({
      type: 'status',
      id: 'status:problem',
      label: input.problem.message,
      icon: input.problem.kind === 'auth' ? 'error' : 'warning',
      ...(action ? { commandId: action.commandId, description: 'Click to sign in again' } : {}),
    });
  } else if (!input.polledOnce) {
    nodes.push({
      type: 'status',
      id: 'status:loading',
      label: 'Loading pull requests...',
      icon: 'sync',
    });
  }

  nodes.push(...discoveryProblemNodes(input.discovery));
  nodes.push(...mergeRuleIssueNodes(input));

  for (const snapshot of input.snapshots) {
    if (snapshot.error) {
      const name = `${snapshot.repo.workspace}/${snapshot.repo.slug}`;
      nodes.push({
        type: 'status',
        id: `status:repo:${name}`,
        label: `${name}: ${describeError(snapshot.error)}`,
        description: ERROR_HINTS[snapshot.error.kind],
        tooltip: `${snapshot.error.message}\nClick to run diagnostics.`,
        icon: 'warning',
        commandId: 'bitbucket-pr.diagnose',
      });
    }
  }

  const multiRepo = input.snapshots.length > 1;
  const allPrs = input.snapshots.flatMap((s) => s.prs);
  for (const { role, label } of GROUPS) {
    const prs = allPrs
      .filter((p) => p.role === role)
      .sort((a, b) => b.pr.updatedOn.localeCompare(a.pr.updatedOn));
    if (prs.length === 0) {
      continue;
    }
    const children = prs.map((p) => buildPrNode(p, input, multiRepo));
    const unread = children.filter((c) => c.type === 'pr' && c.unread).length;
    nodes.push({
      type: 'group',
      id: `group:${role}`,
      role,
      label,
      description: unread > 0 ? `${prs.length} (${unread} new)` : String(prs.length),
      children,
    });
  }

  const empty = emptyResultNode(input, allPrs.length);
  if (empty) {
    nodes.push(empty);
  }

  if (input.polledOnce && (input.unresolvedReviewerChecks ?? 0) > 0) {
    nodes.push({
      type: 'status',
      id: 'status:reviewerChecks',
      label: `${input.unresolvedReviewerChecks} pull request(s) not yet checked for your reviewer role`,
      description: 'Bitbucket leaves reviewers out of lists; checking continues on the next polls',
      icon: 'sync',
    });
  }

  if (input.discovery?.state === 'active' && input.discovery.queriedCount > 0) {
    nodes.push({
      type: 'status',
      id: 'status:discovery',
      label: `Discovery: ${input.discovery.queriedCount} workspace(s)`,
      description: 'Finds pull requests you authored; reviewer PRs only in watched repositories',
      icon: 'info',
    });
  }

  if (input.polledOnce && input.lastUpdated && !input.problem) {
    nodes.push({
      type: 'status',
      id: 'status:updated',
      label: `Last updated ${formatTime(input.lastUpdated)}`,
      icon: 'info',
    });
  }
  return nodes;
}

type StatusNode = Extract<TreeNode, { type: 'status' }>;

const ERROR_LABELS: Record<SourceErrorKind, string> = {
  notFound: 'not found',
  forbidden: 'access denied',
  unexpected: 'unexpected response',
};

const ERROR_HINTS: Record<SourceErrorKind, string> = {
  notFound: 'Check the workspace slug in bitbucket.org/<slug>/<repo>',
  forbidden: 'The token needs read:pullrequest:bitbucket and access to this repository',
  unexpected: 'Run diagnostics',
};

function describeError(error: SourceError): string {
  const status = error.status !== undefined ? ` (HTTP ${error.status})` : '';
  return `${ERROR_LABELS[error.kind]}${status}`;
}

/**
 * After a successful poll that shows no PR at all, say what was queried. (The empty-view
 * welcome text never appears while status nodes exist, so this node carries the message.)
 */
function emptyResultNode(input: TreeModelInput, shownPrs: number): StatusNode | undefined {
  if (
    !input.polledOnce ||
    input.problem ||
    shownPrs > 0 ||
    (input.unresolvedReviewerChecks ?? 0) > 0
  ) {
    return undefined;
  }
  const okReports = (input.sourceReports ?? []).filter((r) => r.outcome === 'ok');
  if (okReports.length === 0) {
    return undefined; // nothing was listed successfully; error nodes explain why
  }
  const listed = okReports.reduce((sum, r) => sum + r.listed, 0);
  return {
    type: 'status',
    id: 'status:empty',
    label:
      listed === 0
        ? 'No open pull requests found in the queried sources'
        : `${listed} open pull request(s) found, none where you are author or reviewer`,
    description: 'Click to run diagnostics',
    icon: 'info',
    commandId: 'bitbucket-pr.diagnose',
  };
}

/** One warning row for a misconfigured merge-ready rule; clicking it opens the rule editor. */
function mergeRuleIssueNodes(input: TreeModelInput): StatusNode[] {
  const issues = input.mergeRuleIssues ?? [];
  const [first] = issues;
  if (first === undefined || input.statusDotsEnabled === false) {
    return [];
  }
  return [
    {
      type: 'status',
      id: 'status:mergeRule',
      label: `Merge-ready rule needs attention (${issues.length})`,
      description: oneLine(first, 110),
      tooltip: `${issues.map((issue) => oneLine(issue, 300)).join('\n')}\nClick to configure the rule.`,
      icon: 'warning',
      commandId: 'bitbucket-pr.configureMergeRules',
    },
  ];
}

/** Warnings and hints about discovery itself (scope missing, no workspaces, per-workspace errors). */
function discoveryProblemNodes(discovery: DiscoveryStatus | undefined): StatusNode[] {
  if (discovery?.state === 'unavailable') {
    return [
      {
        type: 'status',
        id: 'status:discovery',
        label: 'Discovery unavailable: missing scope',
        description: 'Add read:workspace:bitbucket to your token, then click to retry',
        tooltip: 'Only the repositories listed in bitbucketPr.repositories are polled.',
        icon: 'warning',
        commandId: 'bitbucket-pr.discovery.rescan',
      },
    ];
  }
  if (discovery?.state !== 'active') {
    return [];
  }
  const nodes: StatusNode[] = [];
  if (discovery.workspaceCount === 0) {
    nodes.push({
      type: 'status',
      id: 'status:discovery',
      label: 'No workspaces found for this account',
      icon: 'info',
    });
  } else if (discovery.queriedCount === 0) {
    nodes.push({
      type: 'status',
      id: 'status:discovery',
      label: 'Every workspace is excluded from discovery',
      description: 'Check bitbucketPr.discovery.includeWorkspaces / excludeWorkspaces',
      icon: 'info',
      commandId: 'bitbucket-pr.openSettings',
    });
  }
  for (const error of discovery.workspaceErrors) {
    nodes.push({
      type: 'status',
      id: `status:workspace:${error.slug}`,
      label: `${error.slug}: ${describeError(error)}`,
      description: 'Workspace skipped; other workspaces continue',
      tooltip: error.message,
      icon: 'warning',
    });
  }
  return nodes;
}

function threadUnread(thread: CommentThread, prKey: string, read: ReadView): boolean {
  return [thread.root, ...thread.replies].some((c) => read.isCommentUnread(prKey, c.id));
}

function buildPrNode(snap: PrSnapshot, input: TreeModelInput, multiRepo: boolean): TreeNode {
  const { pr, key } = snap;
  const threads = buildThreads(snap.comments);
  const unreadComments = snap.comments.filter((c) => input.read.isCommentUnread(key, c.id)).length;
  const prUnread = input.read.isPrUnread(key);
  const unreadTotal = unreadComments + (prUnread ? 1 : 0);
  const unresolved = threads.filter((t) => !t.resolved).length;
  const dots = input.statusDotsEnabled !== false;
  const statusInput: PrStatusInput = {
    role: snap.role,
    draft: pr.draft,
    review: snap.review,
    mergeReadiness: snap.mergeReadiness,
    mergeRule: snap.mergeRule,
    conflict: snap.conflict,
    unreadComments,
    unseen: prUnread,
  };
  const status = dots ? prStatus(statusInput) : undefined;

  const isAttached = (t: CommentThread): boolean =>
    input.attachments?.isAttached(key, t.root.id) ?? false;
  const attachedCount = threads.filter(isAttached).length;
  // An attached thread stays visible even when resolved, so it can be detached.
  const visible = threads.filter(
    (t) => !input.hideResolved || !t.resolved || threadUnread(t, key, input.read) || isAttached(t),
  );
  // Newest message on top (created_on, descending); ties keep the API order.
  const newestFirst = [...visible].sort((a, b) => compareNewestFirst(a.root, b.root));
  const children: TreeNode[] = newestFirst.map((t) => buildThreadNode(t, snap, input));
  if (snap.commentsTruncated) {
    children.push({
      type: 'more',
      id: `more:${key}`,
      prKey: key,
      label: 'More comments on Bitbucket',
      description: 'Open the pull request to see all',
      ...(pr.htmlUrl ? { htmlUrl: pr.htmlUrl } : {}),
    });
  }

  const linked = input.isLinked(key);
  const linkTitle = linked ? input.linkTitle?.(key) : undefined;
  const parts = [
    unreadTotal > 0 ? `● ${unreadTotal} new` : undefined,
    pr.sourceBranch || pr.destinationBranch
      ? `${pr.sourceBranch} -> ${pr.destinationBranch}`
      : undefined,
    `${unresolved} unresolved`,
    attachedCount > 0 ? `${attachedCount} attached` : undefined,
    multiRepo ? `${snap.repo.workspace}/${snap.repo.slug}` : undefined,
    linked ? (linkTitle ? `Claude: ${oneLine(linkTitle, 30)}` : 'session linked') : undefined,
  ].filter((p): p is string => p !== undefined);

  return {
    type: 'pr',
    id: `pr:${key}`,
    prKey: key,
    label: `#${pr.id} ${oneLine(pr.title, 100)}`,
    description: parts.join(' · '),
    tooltip: [
      `${snap.repo.workspace}/${snap.repo.slug} #${pr.id}`,
      ...(dots ? prStatusLines(statusInput) : []),
      `${pr.commentCount} comment(s), ${pr.taskCount} open task(s)`,
      pr.draft ? 'Draft' : undefined,
      linkTitle ? `Claude session: ${oneLine(linkTitle, 80)}` : undefined,
      attachedCount > 0
        ? `${attachedCount} thread(s) attached for Claude (use "Send attached comments to Claude")`
        : undefined,
    ]
      .filter((p): p is string => p !== undefined)
      .join('\n'),
    unread: prUnread,
    linked,
    attachedCount,
    draft: pr.draft,
    ...(status ? { status } : {}),
    ...(dots && snap.mergeRule
      ? { tooltipCommand: { commandId: 'bitbucket-pr.configureMergeRules', label: 'change rule' } }
      : {}),
    accessibilityLabel: [
      `#${pr.id} ${oneLine(pr.title, 100)}`,
      ...(dots ? prStatusReasons(statusInput) : []),
    ].join(', '),
    ...(pr.htmlUrl ? { htmlUrl: pr.htmlUrl } : {}),
    ...(children.length > 0 ? { children } : {}),
  };
}

function commentLabel(comment: PullRequestComment): string {
  return `${oneLine(comment.author?.displayName ?? 'unknown', 40)}: ${oneLine(comment.text, 60)}`;
}

/** Orders comments by `createdOn` descending; an unparsable date sorts last. */
function compareNewestFirst(a: { createdOn: string }, b: { createdOn: string }): number {
  const ta = Date.parse(a.createdOn);
  const tb = Date.parse(b.createdOn);
  return (Number.isNaN(tb) ? -Infinity : tb) - (Number.isNaN(ta) ? -Infinity : ta) || 0;
}

function buildThreadNode(thread: CommentThread, snap: PrSnapshot, input: TreeModelInput): TreeNode {
  const { root } = thread;
  const where = root.inline
    ? `${oneLine(root.inline.path, 120)}${root.inline.line !== undefined ? `:${root.inline.line}` : ''}`
    : 'General';
  const unread = threadUnread(thread, snap.key, input.read);
  const attached = input.attachments?.isAttached(snap.key, root.id) ?? false;
  const parts = [
    attached ? 'Attached' : undefined,
    unread ? '● new' : undefined,
    where,
    thread.resolved ? 'resolved' : undefined,
  ].filter((p): p is string => p !== undefined);
  const replies: TreeNode[] = [...thread.replies].sort(compareNewestFirst).map((reply) => ({
    type: 'reply',
    id: `reply:${snap.key}:${reply.id}`,
    prKey: snap.key,
    commentIds: [reply.id],
    label: commentLabel(reply),
    ...(input.read.isCommentUnread(snap.key, reply.id) ? { description: '\u25CF new' } : {}),
    unread: input.read.isCommentUnread(snap.key, reply.id),
    ...(reply.htmlUrl ? { htmlUrl: reply.htmlUrl } : {}),
  }));
  return {
    type: 'thread',
    id: `thread:${snap.key}:${root.id}`,
    prKey: snap.key,
    commentIds: [root.id, ...thread.replies.map((r) => r.id)],
    label: commentLabel(root),
    description: parts.join(' · '),
    tooltip: oneLine(root.text, 500),
    unread,
    resolved: thread.resolved,
    attached,
    ...(root.htmlUrl ? { htmlUrl: root.htmlUrl } : {}),
    ...(replies.length > 0 ? { children: replies } : {}),
  };
}

/**
 * The `viewItem` value menus match on (`when` clauses in package.json):
 * `pr`, `prLinked`, `prAttached`, `prLinkedAttached` (Linked before Attached), `thread`,
 * `threadAttached`, `reply`, `group`, `more`. Status rows have none.
 */
export function contextValueOf(node: TreeNode): string | undefined {
  switch (node.type) {
    case 'pr':
      return `pr${node.linked ? 'Linked' : ''}${node.attachedCount > 0 ? 'Attached' : ''}`;
    case 'thread':
      return node.attached ? 'threadAttached' : 'thread';
    case 'reply':
    case 'group':
    case 'more':
      return node.type;
    case 'status':
      return undefined;
  }
}
