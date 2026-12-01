import type { ClaudeExtensionPort } from './openTarget';

/**
 * Claude Code applies the initial prompt of `claude-vscode.primaryEditor.open` only to a
 * session that is not open yet (checked in 2.1.333). For a session that already has a tab,
 * a sidebar view or a restored tab it focuses that view and drops the prompt. This module
 * decides how to hand the text over in that case. Nothing here submits anything.
 */

/** `bitbucketPr.claude.alreadyOpenDelivery`. */
export type ExistingTabDelivery = 'mention' | 'paste' | 'clipboard';

/** What the open Claude Code tabs say about a session before it is opened. */
export type OpenState = 'likely-open' | 'possibly-open' | 'not-open';

export const NEW_TAB_TIMEOUT_MS = 3000;
export const ACTIVE_TAB_TIMEOUT_MS = 2000;

const ELLIPSIS = '…';

function collapseWhitespace(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

/**
 * Does a Claude Code tab label belong to a session titled `title`? The extension names the
 * tab after the session title, cut to 24 characters plus an ellipsis (`hbe`), and matches
 * labels to titles the same way itself (`gbe`). Titles can change after linking, so a
 * mismatch proves nothing.
 */
export function tabLabelMatches(label: string, title: string | undefined): boolean {
  const wanted = collapseWhitespace(title ?? '');
  const shown = collapseWhitespace(label);
  if (wanted === '' || shown === '') {
    return false;
  }
  if (shown.endsWith(ELLIPSIS)) {
    const prefix = shown.slice(0, -1);
    return prefix !== '' && wanted.startsWith(prefix);
  }
  return shown === wanted;
}

export function classifyOpenState(title: string | undefined, labels: string[]): OpenState {
  if (labels.some((label) => tabLabelMatches(label, title))) {
    return 'likely-open';
  }
  return labels.length > 0 ? 'possibly-open' : 'not-open';
}

/**
 * Claude Code refuses to @-mention a path containing `#` or `"` and ignores one that starts
 * with `~`; a line break would end the mention early.
 */
export function isMentionablePath(filePath: string): boolean {
  return filePath !== '' && !/["#\r\n]/.test(filePath) && !filePath.startsWith('~');
}

/** File name stem for a PR's prompt file: `ws/repo#12` becomes `ws-repo-pr12`. */
export function promptFileStem(prKey: string): string {
  const stem = prKey
    .replace(/#/g, '-pr')
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/^[.-]+/, '')
    .slice(0, 60);
  return stem === '' ? 'pr' : stem;
}

export type MentionOutcome =
  | 'requested'
  | 'not-attempted'
  | 'failed'
  | 'file-failed'
  | 'unmentionable-path'
  | 'unavailable'
  | 'tab-not-confirmed';

export type PasteOutcome =
  'requested' | 'not-attempted' | 'failed' | 'no-clipboard' | 'tab-not-confirmed';

export interface ExistingTabOutcome {
  /** `likely-open`: a tab label matched up front. `prompt-not-applied`: Claude Code opened no new tab. */
  how: 'likely-open' | 'prompt-not-applied';
  /** A Claude Code tab was confirmed as the active editor before text was handed over. */
  tabFocused: boolean;
  clipboardCopied: boolean;
  mention: MentionOutcome;
  /** Where the comments were written when a mention was prepared. */
  filePath?: string;
  paste: PasteOutcome;
}

export interface ExistingTabRequest {
  how: ExistingTabOutcome['how'];
  delivery: ExistingTabDelivery;
  promptText: string;
  fileStem: string;
  sessionTitle: string | undefined;
  mentionCommandRegistered: boolean;
}

/**
 * The session is already open and Claude Code has focused it. Copies the prompt to the
 * clipboard (always), then, depending on `delivery`, writes it to a file and asks Claude
 * Code to @-mention that file, or asks the editor to paste it. Neither can be confirmed
 * from here, so the outcome only records what was requested. Never throws.
 */
export async function deliverToExistingTab(
  port: ClaudeExtensionPort,
  request: ExistingTabRequest,
): Promise<ExistingTabOutcome> {
  let clipboardCopied = false;
  try {
    await port.copyToClipboard(request.promptText);
    clipboardCopied = true;
  } catch {
    // Reported through the outcome; the other mechanisms may still work.
  }
  const outcome: ExistingTabOutcome = {
    how: request.how,
    tabFocused: false,
    clipboardCopied,
    mention: 'not-attempted',
    paste: 'not-attempted',
  };
  if (request.delivery === 'clipboard') {
    return outcome;
  }

  // Without this check the extension would hand the text to whichever chat it considers
  // visible, which may be another session.
  outcome.tabFocused = await port.waitForActiveClaudeTab(
    request.sessionTitle,
    ACTIVE_TAB_TIMEOUT_MS,
  );

  if (request.delivery === 'paste') {
    outcome.paste = await requestPaste(port, outcome);
    return outcome;
  }
  const mention = await requestMention(port, request, outcome);
  outcome.mention = mention.outcome;
  if (mention.filePath !== undefined) {
    outcome.filePath = mention.filePath;
  }
  return outcome;
}

async function requestPaste(
  port: ClaudeExtensionPort,
  outcome: ExistingTabOutcome,
): Promise<PasteOutcome> {
  if (!outcome.clipboardCopied) {
    return 'no-clipboard';
  }
  if (!outcome.tabFocused) {
    return 'tab-not-confirmed';
  }
  try {
    await port.pasteIntoActiveChat();
    return 'requested';
  } catch {
    return 'failed';
  }
}

async function requestMention(
  port: ClaudeExtensionPort,
  request: ExistingTabRequest,
  outcome: ExistingTabOutcome,
): Promise<{ outcome: MentionOutcome; filePath?: string }> {
  if (!request.mentionCommandRegistered) {
    return { outcome: 'unavailable' };
  }
  let filePath: string;
  try {
    filePath = await port.writePromptFile(request.fileStem, request.promptText);
  } catch {
    return { outcome: 'file-failed' };
  }
  if (!isMentionablePath(filePath)) {
    return { outcome: 'unmentionable-path', filePath };
  }
  if (!outcome.tabFocused) {
    return { outcome: 'tab-not-confirmed', filePath };
  }
  try {
    await port.mentionFile(filePath);
    return { outcome: 'requested', filePath };
  } catch {
    return { outcome: 'failed', filePath };
  }
}

function basename(filePath: string): string {
  return filePath.split(/[\\/]/).pop() ?? filePath;
}

function mentionPhrase(outcome: ExistingTabOutcome): string | undefined {
  const file = outcome.filePath === undefined ? 'the comments file' : basename(outcome.filePath);
  switch (outcome.mention) {
    case 'requested':
      return `asked Claude Code to add an @-mention of ${file}`;
    case 'failed':
      return 'could not add the @-mention';
    case 'file-failed':
      return 'could not write the comments file';
    case 'unmentionable-path':
      return 'could not @-mention the comments file (Claude Code rejects its path)';
    case 'unavailable':
      return 'the @-mention command of Claude Code is not available';
    case 'tab-not-confirmed':
      return 'skipped the @-mention because the tab was not confirmed in front';
    case 'not-attempted':
      return undefined;
  }
}

function pastePhrase(outcome: ExistingTabOutcome): string | undefined {
  switch (outcome.paste) {
    case 'requested':
      return 'asked the editor to paste the prompt into its input';
    case 'failed':
      return 'could not paste the prompt';
    case 'no-clipboard':
      return 'skipped the paste because the clipboard copy failed';
    case 'tab-not-confirmed':
      return 'skipped the paste because the tab was not confirmed in front';
    case 'not-attempted':
      return undefined;
  }
}

/**
 * What to tell the user when a session was already open. Says what was requested, never
 * that the text is in the input, because that cannot be observed.
 */
export function existingTabNotice(outcome: ExistingTabOutcome): string {
  const lead =
    outcome.how === 'likely-open'
      ? 'A tab of this session is already open'
      : 'Session already open (Claude Code does not apply a prompt to it)';
  const steps = [
    outcome.tabFocused ? 'focused it' : 'could not confirm that its tab is in front',
    mentionPhrase(outcome),
    pastePhrase(outcome),
    outcome.clipboardCopied
      ? 'copied the full prompt to the clipboard'
      : 'could not copy the prompt to the clipboard',
  ].filter((step): step is string => step !== undefined);

  const tail = [
    outcome.clipboardCopied
      ? 'Prompt copied — paste (Ctrl+V) into the Claude input if it is not shown.'
      : 'Use "Copy Attached Comments Prompt" to get the text.',
    'Nothing was sent; review it and press Enter.',
  ];
  if (outcome.mention === 'requested') {
    tail.push(
      'The file is outside the workspace, so Claude Code may ask permission to read it before it can use it.',
    );
  }
  return `${lead}: ${steps.join(', ')}. ${tail.join(' ')}`;
}
