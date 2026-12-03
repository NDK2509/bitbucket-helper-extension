import * as fs from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { oneLine } from '../util/text';
import { isPlausibleAbsolutePath, isSessionId } from './marker';

/**
 * Local discovery of Claude Code sessions. Claude Code keeps one transcript per session at
 * `<config dir>/projects/<encoded cwd>/<session-id>.jsonl` (observed on Claude Code 2.1.318; not a
 * documented public contract, so every read is defensive and failures degrade to "not found").
 * Session text never leaves this module except as a single-line, length-limited title.
 */

export const DEFAULT_SESSION_LIMIT = 200;
export const TITLE_MAX_CHARS = 80;
export const UNTITLED = '(untitled session)';

/**
 * Bytes read from each end of a transcript. Everything needed is in these windows: the first
 * user prompt, cwd and branch are within the first ~60 KB, and the (re-emitted) `ai-title`,
 * `custom-title` and `last-prompt` lines are within ~35 KB of the end. A file no larger than
 * both windows together is read once.
 */
const HEAD_BYTES = 128 * 1024;
const TAIL_BYTES = 128 * 1024;
const STAT_CONCURRENCY = 32;
const PARSE_CONCURRENCY = 8;
const PROMPT_SCAN_CHARS = 4000;

export interface SessionSummary {
  /** Lower-case UUID taken from the file name. */
  id: string;
  /** Working directory the session ran in (absolute), when recorded. */
  cwd?: string;
  /** Branch at the end of the transcript (the branch a PR was most likely made on). */
  gitBranch?: string;
  /** Branch at the start of the transcript, when it differs. */
  startBranch?: string;
  /** Single-line title: custom title, AI title, first prompt, or a placeholder. */
  title: string;
  /** File modification time, milliseconds since the epoch. */
  modifiedAt: number;
}

export interface ListSessionsOptions {
  /** Newest N transcripts are parsed; the rest are only counted. */
  limit?: number;
  env?: NodeJS.ProcessEnv;
  homeDir?: string;
  signal?: AbortSignal;
}

export interface SessionListing {
  sessions: SessionSummary[];
  /** Transcript files found, including those beyond `limit`. */
  totalFound: number;
  projectsDir: string;
}

/** `CLAUDE_CONFIG_DIR` when set, otherwise `~/.claude`. */
export function resolveClaudeConfigDir(
  env: NodeJS.ProcessEnv = process.env,
  homeDir: string = os.homedir(),
): string {
  const configured = env['CLAUDE_CONFIG_DIR']?.trim();
  return path.resolve(configured ? configured : path.join(homeDir, '.claude'));
}

/**
 * Lists sessions, newest first. Missing directories, unreadable files and corrupt lines are
 * skipped silently; this never throws for I/O problems.
 */
export async function listSessions(options: ListSessionsOptions = {}): Promise<SessionListing> {
  const limit = Math.max(1, Math.floor(options.limit ?? DEFAULT_SESSION_LIMIT));
  const projectsDir = path.join(resolveClaudeConfigDir(options.env, options.homeDir), 'projects');
  const { signal } = options;

  const candidates = await findTranscripts(projectsDir, signal);
  candidates.sort(byNewest);
  const newest = dedupeById(candidates).slice(0, limit);

  const parsed = await mapLimit(newest, PARSE_CONCURRENCY, signal, (file) =>
    summarizeTranscript(file),
  );
  return {
    sessions: parsed.filter((s): s is SessionSummary => s !== undefined),
    totalFound: candidates.length,
    projectsDir,
  };
}

/** Ids of every transcript that exists now (file names only; nothing is read). */
export async function snapshotSessionIds(
  options: Pick<ListSessionsOptions, 'env' | 'homeDir' | 'signal'> = {},
): Promise<Set<string>> {
  const projectsDir = path.join(resolveClaudeConfigDir(options.env, options.homeDir), 'projects');
  const found = await findTranscripts(projectsDir, options.signal);
  return new Set(found.map((t) => t.id));
}

/**
 * Sessions whose transcript is not in `known` and was written at or after `sinceMs`
 * (milliseconds since the epoch), newest first. Only those few files are parsed, so this is
 * cheap enough to poll. Never throws for I/O problems.
 */
export async function listSessionsSince(
  known: ReadonlySet<string>,
  sinceMs: number,
  options: Pick<ListSessionsOptions, 'env' | 'homeDir' | 'signal'> = {},
): Promise<SessionSummary[]> {
  const projectsDir = path.join(resolveClaudeConfigDir(options.env, options.homeDir), 'projects');
  const found = await findTranscripts(projectsDir, options.signal);
  const fresh = dedupeById(
    found.filter((t) => !known.has(t.id) && t.modifiedAt >= sinceMs).sort(byNewest),
  );
  const parsed = await mapLimit(fresh, PARSE_CONCURRENCY, options.signal, (file) =>
    summarizeTranscript(file),
  );
  return parsed.filter((s): s is SessionSummary => s !== undefined);
}

function byNewest(a: Transcript, b: Transcript): number {
  return b.modifiedAt - a.modifiedAt;
}

interface Transcript {
  id: string;
  file: string;
  size: number;
  modifiedAt: number;
}

async function findTranscripts(
  projectsDir: string,
  signal: AbortSignal | undefined,
): Promise<Transcript[]> {
  const projectDirs = await readDirNames(projectsDir);
  const perDir = await mapLimit(projectDirs, STAT_CONCURRENCY, signal, async (name) => {
    const dir = path.join(projectsDir, name);
    const entries = await readDirNames(dir);
    const found = await Promise.all(
      entries.map(async (entry): Promise<Transcript | undefined> => {
        const id = entry.endsWith('.jsonl') ? entry.slice(0, -'.jsonl'.length) : '';
        if (!isSessionId(id)) {
          return undefined;
        }
        const file = path.join(dir, entry);
        try {
          const stat = await fs.stat(file);
          return stat.isFile() && stat.size > 0
            ? { id: id.toLowerCase(), file, size: stat.size, modifiedAt: stat.mtimeMs }
            : undefined;
        } catch {
          return undefined;
        }
      }),
    );
    return found.filter((t): t is Transcript => t !== undefined);
  });
  return perDir.flatMap((transcripts) => transcripts ?? []);
}

async function readDirNames(dir: string): Promise<string[]> {
  try {
    return await fs.readdir(dir);
  } catch {
    return []; // missing, not a directory, or unreadable
  }
}

/** The same session id can appear in two project folders; keep the newest (input is sorted). */
function dedupeById(sorted: Transcript[]): Transcript[] {
  const seen = new Set<string>();
  return sorted.filter((t) => !seen.has(t.id) && seen.add(t.id));
}

/** Runs `task` over `items` with bounded concurrency; stops starting new work once aborted. */
async function mapLimit<T, R>(
  items: readonly T[],
  concurrency: number,
  signal: AbortSignal | undefined,
  task: (item: T) => Promise<R>,
): Promise<(R | undefined)[]> {
  const results: (R | undefined)[] = new Array<R | undefined>(items.length).fill(undefined);
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < items.length && !signal?.aborted) {
      const index = next;
      next += 1;
      results[index] = await task(items[index] as T);
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, worker));
  return results;
}

async function summarizeTranscript(file: Transcript): Promise<SessionSummary | undefined> {
  let handle: FileHandle | undefined;
  try {
    handle = await fs.open(file.file, 'r');
    const facts: Facts = {};
    if (file.size <= HEAD_BYTES + TAIL_BYTES) {
      applyLines(facts, splitLines(await readRange(handle, 0, file.size), false, false));
    } else {
      const head = await readRange(handle, 0, HEAD_BYTES);
      applyLines(facts, splitLines(head, false, true)); // the last head line may be cut off
      const tail = await readRange(handle, file.size - TAIL_BYTES, TAIL_BYTES);
      applyLines(facts, splitLines(tail, true, false)); // the first tail line may be cut off
    }
    return toSummary(file, facts);
  } catch {
    return undefined;
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

async function readRange(handle: FileHandle, position: number, length: number): Promise<string> {
  const buffer = Buffer.alloc(length);
  const { bytesRead } = await handle.read(buffer, 0, length, position);
  return buffer.toString('utf8', 0, bytesRead);
}

function splitLines(text: string, dropFirst: boolean, dropLast: boolean): string[] {
  const lines = text.split('\n');
  if (dropFirst) {
    lines.shift();
  }
  if (dropLast) {
    lines.pop();
  }
  return lines;
}

interface Facts {
  cwd?: string;
  firstBranch?: string;
  lastBranch?: string;
  customTitle?: string;
  aiTitle?: string;
  firstPrompt?: string;
  lastPrompt?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Folds lines (in file order) into `facts`: "first" fields keep the first value, others the last. */
function applyLines(facts: Facts, lines: string[]): void {
  for (const line of lines) {
    if (!line.startsWith('{')) {
      continue;
    }
    let entry: unknown;
    try {
      entry = JSON.parse(line);
    } catch {
      continue; // corrupt or truncated line
    }
    if (!isRecord(entry)) {
      continue;
    }
    const cwd = entry['cwd'];
    if (facts.cwd === undefined && typeof cwd === 'string' && isPlausibleAbsolutePath(cwd)) {
      facts.cwd = cwd;
    }
    const branch = entry['gitBranch'];
    if (typeof branch === 'string' && branch !== '' && branch !== 'HEAD') {
      facts.firstBranch ??= branch;
      facts.lastBranch = branch;
    }
    switch (entry['type']) {
      case 'custom-title':
        facts.customTitle = titleOf(entry['customTitle']) ?? facts.customTitle;
        break;
      case 'ai-title':
        facts.aiTitle = titleOf(entry['aiTitle']) ?? facts.aiTitle;
        break;
      case 'last-prompt':
        facts.lastPrompt = titleOf(entry['lastPrompt']) ?? facts.lastPrompt;
        break;
      case 'user':
        if (facts.firstPrompt === undefined && isHumanPrompt(entry)) {
          facts.firstPrompt = titleOf(promptText(entry['message']));
        }
        break;
    }
  }
}

function titleOf(value: unknown): string | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }
  const title = oneLine(value.slice(0, PROMPT_SCAN_CHARS), TITLE_MAX_CHARS);
  return title === '' ? undefined : title;
}

/** Excludes injected meta messages, sub-agent traffic and compaction summaries. */
function isHumanPrompt(entry: Record<string, unknown>): boolean {
  return !entry['isMeta'] && !entry['isSidechain'] && !entry['isCompactSummary'];
}

const NOISE_PART =
  /^(<(ide_[a-z_]+|system-reminder|local-command-[a-z]+|command-stdout)\b|\[Request)/;
const COMMAND_NAME = /<command-name>([^<]{1,100})<\/command-name>/;
const COMMAND_ARGS = /<command-args>([^<]{0,2000})<\/command-args>/;

/**
 * The text a person typed in a `user` entry, or undefined for tool results and injected
 * context. A slash command is rendered as `/name args`.
 */
function promptText(message: unknown): string | undefined {
  const content = isRecord(message) ? message['content'] : undefined;
  const parts: unknown[] =
    typeof content === 'string' ? [content] : Array.isArray(content) ? content : [];
  for (const part of parts) {
    const text =
      typeof part === 'string'
        ? part
        : isRecord(part) && part['type'] === 'text'
          ? part['text']
          : undefined;
    if (typeof text !== 'string') {
      continue;
    }
    const head = text.slice(0, PROMPT_SCAN_CHARS * 2).trim();
    const command = COMMAND_NAME.exec(head)?.[1];
    if (command) {
      return `${command} ${COMMAND_ARGS.exec(head)?.[1] ?? ''}`.trim();
    }
    if (head !== '' && !NOISE_PART.test(head)) {
      return head;
    }
  }
  return undefined;
}

function toSummary(file: Transcript, facts: Facts): SessionSummary {
  const lastBranch = facts.lastBranch;
  return {
    id: file.id,
    title: facts.customTitle ?? facts.aiTitle ?? facts.firstPrompt ?? facts.lastPrompt ?? UNTITLED,
    modifiedAt: file.modifiedAt,
    ...(facts.cwd ? { cwd: facts.cwd } : {}),
    ...(lastBranch ? { gitBranch: lastBranch } : {}),
    ...(facts.firstBranch && facts.firstBranch !== lastBranch
      ? { startBranch: facts.firstBranch }
      : {}),
  };
}
