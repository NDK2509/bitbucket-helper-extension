import type { CommentThread } from '../poll/threads';
import { oneLine } from '../util/text';
import { attachedThreads, unresolvedThreads } from './attachments';
import { buildPrompt } from './prompt';
import type { PromptPr, PromptScope } from './prompt';

export interface NewSessionPromptInput {
  pr: PromptPr;
  /** `workspace/repo` of the pull request. */
  repo: string;
  /** Threads to hand over; may be empty. */
  threads: CommentThread[];
  scope: PromptScope;
  maxChars: number;
}

export interface NewSessionPrompt {
  /** Context block, then the comments (when any fit), or a request placeholder. */
  text: string;
  includedThreads: number;
  omittedThreads: number;
  includedRootIds: number[];
  /** There were comments to send but not even the first fit into `maxChars`. */
  commentsTooLarge: boolean;
}

const MAX_TITLE_CHARS = 200;
const MAX_BRANCH_CHARS = 100;
const MAX_URL_CHARS = 300;

export const REQUEST_PLACEHOLDER =
  'My request: (type it here, for example "Review this pull request")';

/** Which threads a new session starts with: the attached ones, else the unresolved ones, else none. */
export function threadsForNewSession(
  threads: CommentThread[],
  attachedRootIds: readonly number[],
): { threads: CommentThread[]; scope: PromptScope } {
  const attached = attachedThreads(threads, attachedRootIds);
  return attached.length > 0
    ? { threads: attached, scope: 'selected' }
    : { threads: unresolvedThreads(threads), scope: 'unresolved' };
}

/** All text from the pull request is sanitized and length-limited, like the comment prompts. */
export function formatContextBlock(pr: PromptPr, repo: string): string {
  const url = pr.url ? ` (${oneLine(pr.url, MAX_URL_CHARS)})` : '';
  return [
    `This is a new Claude Code session for Bitbucket pull request #${pr.id} "${oneLine(pr.title, MAX_TITLE_CHARS)}"${url}.`,
    `Repository: ${oneLine(repo, MAX_BRANCH_CHARS)}`,
    `Branches: ${oneLine(pr.sourceBranch, MAX_BRANCH_CHARS)} (source) -> ${oneLine(pr.destinationBranch, MAX_BRANCH_CHARS)} (destination)`,
    "Before you change any code, check which git branch is checked out here and tell me if it is not the pull request's source branch.",
    'Do not push, post replies or resolve any thread on Bitbucket without asking me first.',
  ].join('\n');
}

/**
 * Prompt for a fresh session: a short pull request context block, then the comments through
 * the regular prompt builder (same sanitizing, same numbering, the size cap covers the whole
 * text). Without comments the context is followed by a placeholder for the user's own request.
 */
export function buildNewSessionPrompt(input: NewSessionPromptInput): NewSessionPrompt {
  const context = formatContextBlock(input.pr, input.repo);
  const withoutComments = (commentsTooLarge: boolean, omitted: number): NewSessionPrompt => ({
    text: `${context}\n\n${REQUEST_PLACEHOLDER}`,
    includedThreads: 0,
    omittedThreads: omitted,
    includedRootIds: [],
    commentsTooLarge,
  });

  const candidates =
    input.scope === 'unresolved' ? unresolvedThreads(input.threads) : input.threads;
  if (candidates.length === 0) {
    return withoutComments(false, 0);
  }
  const built = buildPrompt(
    input.pr,
    input.threads,
    Math.max(0, input.maxChars - context.length - 2),
    input.scope,
  );
  if (built.includedThreads === 0) {
    return withoutComments(true, built.omittedThreads);
  }
  return {
    text: `${context}\n\n${built.text}`,
    includedThreads: built.includedThreads,
    omittedThreads: built.omittedThreads,
    includedRootIds: built.includedRootIds,
    commentsTooLarge: false,
  };
}
