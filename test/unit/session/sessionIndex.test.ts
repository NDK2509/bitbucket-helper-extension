import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_SESSION_LIMIT,
  TITLE_MAX_CHARS,
  UNTITLED,
  listSessions,
  listSessionsSince,
  snapshotSessionIds,
  resolveClaudeConfigDir,
} from '../../../src/session/sessionIndex';

const ID_A = '11111111-1111-4111-8111-111111111111';
const ID_B = '22222222-2222-4222-8222-222222222222';
const ID_C = '33333333-3333-4333-8333-333333333333';

let configDir: string;
let projectsDir: string;

beforeEach(async () => {
  configDir = await fs.mkdtemp(path.join(os.tmpdir(), 'claude-sessions-'));
  projectsDir = path.join(configDir, 'projects');
  await fs.mkdir(projectsDir);
});

afterEach(async () => {
  await fs.rm(configDir, { recursive: true, force: true });
});

const lines = (...entries: unknown[]): string =>
  entries.map((e) => (typeof e === 'string' ? e : JSON.stringify(e))).join('\n') + '\n';

const owner = (id: string) => ({ type: 'session-owner', sessionId: id });
const user = (text: unknown, extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  type: 'user',
  message: { role: 'user', content: text },
  cwd: '/work/app',
  gitBranch: 'main',
  ...extra,
});

async function writeSession(
  id: string,
  content: string,
  options: { project?: string; mtime?: Date } = {},
): Promise<string> {
  const dir = path.join(projectsDir, options.project ?? '-work-app');
  await fs.mkdir(dir, { recursive: true });
  const file = path.join(dir, `${id}.jsonl`);
  await fs.writeFile(file, content);
  if (options.mtime) {
    await fs.utimes(file, options.mtime, options.mtime);
  }
  return file;
}

const list = (limit?: number) =>
  listSessions({
    env: { CLAUDE_CONFIG_DIR: configDir },
    homeDir: '/nonexistent',
    ...(limit ? { limit } : {}),
  });

describe('resolveClaudeConfigDir', () => {
  it('prefers CLAUDE_CONFIG_DIR and falls back to ~/.claude', () => {
    expect(resolveClaudeConfigDir({ CLAUDE_CONFIG_DIR: '/custom/claude' }, '/home/me')).toBe(
      '/custom/claude',
    );
    expect(resolveClaudeConfigDir({ CLAUDE_CONFIG_DIR: '  ' }, '/home/me')).toBe(
      '/home/me/.claude',
    );
    expect(resolveClaudeConfigDir({}, '/home/me')).toBe('/home/me/.claude');
  });
});

describe('listSessions: valid transcripts', () => {
  it('reads cwd, branch, AI title and mtime from a normal session', async () => {
    const mtime = new Date('2026-11-01T10:00:00Z');
    await writeSession(
      ID_A,
      lines(
        owner(ID_A),
        user('Fix the login bug', { gitBranch: 'feature/login' }),
        {
          type: 'assistant',
          message: { content: 'ok' },
          cwd: '/work/app',
          gitBranch: 'feature/login',
        },
        { type: 'ai-title', aiTitle: 'Fix login redirect', sessionId: ID_A },
        { type: 'last-prompt', lastPrompt: 'thanks', sessionId: ID_A },
      ),
      { mtime },
    );

    const { sessions, totalFound, projectsDir: found } = await list();

    expect(found).toBe(projectsDir);
    expect(totalFound).toBe(1);
    expect(sessions).toEqual([
      {
        id: ID_A,
        cwd: '/work/app',
        gitBranch: 'feature/login',
        title: 'Fix login redirect',
        modifiedAt: mtime.getTime(),
      },
    ]);
  });

  it('prefers a custom title, then the latest AI title, then the first prompt, then the last prompt', async () => {
    await writeSession(
      ID_A,
      lines(
        user('first prompt'),
        { type: 'ai-title', aiTitle: 'old ai title' },
        { type: 'ai-title', aiTitle: 'new ai title' },
        { type: 'custom-title', customTitle: 'My rename', sessionId: ID_A },
      ),
    );
    await writeSession(ID_B, lines(user('first prompt'), { type: 'ai-title', aiTitle: 'AI wins' }));
    await writeSession(
      ID_C,
      lines(owner(ID_C), user('Just the prompt'), { type: 'last-prompt', lastPrompt: 'z' }),
    );
    const byId = new Map((await list()).sessions.map((s) => [s.id, s.title]));
    expect(byId.get(ID_A)).toBe('My rename');
    expect(byId.get(ID_B)).toBe('AI wins');
    expect(byId.get(ID_C)).toBe('Just the prompt');

    await writeSession(
      ID_C,
      lines(owner(ID_C), { type: 'last-prompt', lastPrompt: 'only last prompt' }),
    );
    expect((await list()).sessions.find((s) => s.id === ID_C)?.title).toBe('only last prompt');
  });

  it('skips injected context, tool results, meta and sidechain entries when finding the first prompt', async () => {
    await writeSession(
      ID_A,
      lines(
        user([{ type: 'tool_result', content: 'x' }]),
        user('meta text', { isMeta: true }),
        user('sub agent text', { isSidechain: true }),
        user([
          { type: 'text', text: '<ide_opened_file>The user opened a.ts</ide_opened_file>' },
          { type: 'text', text: '<system-reminder>ignore</system-reminder>' },
          { type: 'text', text: 'Implement the retry logic' },
        ]),
      ),
    );
    expect((await list()).sessions[0]?.title).toBe('Implement the retry logic');
  });

  it('renders a slash command as "/name args"', async () => {
    await writeSession(
      ID_A,
      lines(
        user(
          '<command-message>x is running</command-message>\n<command-name>/senior-dev</command-name>\n<command-args>implement US-001</command-args>',
        ),
      ),
    );
    expect((await list()).sessions[0]?.title).toBe('/senior-dev implement US-001');
  });

  it('flattens, sanitizes and truncates titles to one line of at most 80 characters', async () => {
    const long = `line one\n\tline two \u001b[31m${'x'.repeat(300)}`;
    await writeSession(ID_A, lines(user(long)));
    const title = (await list()).sessions[0]?.title ?? '';
    expect(title.includes('\n') || title.includes('\t') || title.includes('\u001b')).toBe(false);
    expect(title.length).toBeLessThanOrEqual(TITLE_MAX_CHARS + 3);
    expect(title.startsWith('line one line two')).toBe(true);
  });

  it('records the start branch separately and ignores detached HEAD', async () => {
    await writeSession(
      ID_A,
      lines(user('go', { gitBranch: 'main' }), user('later', { gitBranch: 'feature/x' })),
    );
    await writeSession(ID_B, lines(user('go', { gitBranch: 'HEAD' })));
    const byId = new Map((await list()).sessions.map((s) => [s.id, s]));
    expect(byId.get(ID_A)).toMatchObject({ gitBranch: 'feature/x', startBranch: 'main' });
    expect(byId.get(ID_B)?.gitBranch).toBeUndefined();
  });

  it('lists newest first across project folders and keeps one entry per session id', async () => {
    await writeSession(ID_A, lines(user('older')), {
      project: '-p1',
      mtime: new Date('2026-01-01T00:00:00Z'),
    });
    await writeSession(ID_B, lines(user('newest')), {
      project: '-p2',
      mtime: new Date('2026-03-01T00:00:00Z'),
    });
    await writeSession(ID_B, lines(user('stale copy')), {
      project: '-p1',
      mtime: new Date('2026-02-01T00:00:00Z'),
    });
    const { sessions, totalFound } = await list();
    expect(sessions.map((s) => [s.id, s.title])).toEqual([
      [ID_B, 'newest'],
      [ID_A, 'older'],
    ]);
    expect(totalFound).toBe(3);
  });
});

describe('listSessions: bounds and tolerance', () => {
  it('parses only the newest N files', async () => {
    const ids = [ID_A, ID_B, ID_C];
    for (const [i, id] of ids.entries()) {
      await writeSession(id, lines(user(`session ${i}`)), {
        mtime: new Date(Date.UTC(2026, 0, 1 + i)),
      });
    }
    const { sessions, totalFound } = await list(2);
    expect(sessions.map((s) => s.id)).toEqual([ID_C, ID_B]);
    expect(totalFound).toBe(3);
  });

  it('uses a default limit of 200', () => {
    expect(DEFAULT_SESSION_LIMIT).toBe(200);
  });

  it('returns nothing when the projects directory does not exist or is a file', async () => {
    await fs.rm(projectsDir, { recursive: true });
    expect(await list()).toMatchObject({ sessions: [], totalFound: 0 });
    await fs.writeFile(projectsDir, 'not a directory');
    expect(await list()).toMatchObject({ sessions: [], totalFound: 0 });
    expect(
      await listSessions({ env: {}, homeDir: path.join(configDir, 'no-such-home') }),
    ).toMatchObject({ sessions: [] });
  });

  it('skips empty files, non-UUID names, other extensions and directories', async () => {
    await writeSession(ID_A, '');
    await writeSession('not-a-uuid', lines(user('x')));
    await fs.writeFile(path.join(projectsDir, '-work-app', `${ID_B}.txt`), lines(user('x')));
    await fs.mkdir(path.join(projectsDir, '-work-app', `${ID_C}.jsonl`));
    await fs.writeFile(path.join(projectsDir, 'stray-file.jsonl'), lines(user('x')));
    expect(await list()).toMatchObject({ sessions: [], totalFound: 0 });
  });

  it('tolerates corrupt, truncated and non-object lines', async () => {
    await writeSession(
      ID_A,
      lines(
        '{"type":"user","message":{"content":"broken',
        'not json at all',
        '[1,2,3]',
        '"a string"',
        'null',
        user('Survivor prompt'),
        '{"type":"ai-title","aiTitle":',
      ),
    );
    expect((await list()).sessions[0]?.title).toBe('Survivor prompt');
  });

  it('lists a file that is entirely garbage as an untitled session without cwd', async () => {
    await writeSession(ID_A, 'garbage\n\u0000\u0001\nmore garbage');
    const [session] = (await list()).sessions;
    expect(session).toMatchObject({ id: ID_A, title: UNTITLED });
    expect(session?.cwd).toBeUndefined();
  });

  it('ignores a cwd that is not an absolute path', async () => {
    await writeSession(ID_A, lines(user('hi', { cwd: 'relative/dir' })));
    expect((await list()).sessions[0]?.cwd).toBeUndefined();
  });

  it('finds head and tail facts in a large file without reading the middle', async () => {
    const filler = JSON.stringify({ type: 'api-request-blob', blob: 'é😀'.repeat(20000) });
    const middle = Array.from({ length: 30 }, () => filler).join('\n');
    await writeSession(
      ID_A,
      lines(
        owner(ID_A),
        user('Head prompt', { gitBranch: 'main' }),
        middle,
        user('later', { gitBranch: 'feature/tail' }),
        { type: 'ai-title', aiTitle: 'Title near the end' },
      ),
    );
    const [session] = (await list()).sessions;
    expect(session).toMatchObject({
      title: 'Title near the end',
      gitBranch: 'feature/tail',
      startBranch: 'main',
      cwd: '/work/app',
    });
  });

  it('never loads a multi-gigabyte transcript (sparse 2.5 GB file)', async () => {
    const size = 2.5 * 1024 ** 3;
    const file = path.join(projectsDir, '-work-app', `${ID_A}.jsonl`);
    await fs.mkdir(path.dirname(file), { recursive: true });
    const handle = await fs.open(file, 'w');
    try {
      await handle.write(lines(user('Huge head prompt', { gitBranch: 'feature/huge' })), 0);
      const tail = Buffer.from(`\n${lines({ type: 'ai-title', aiTitle: 'Huge session title' })}`);
      await handle.write(tail, 0, tail.length, size - tail.length);
    } finally {
      await handle.close();
    }
    const [session] = (await list()).sessions;
    expect(session).toMatchObject({
      id: ID_A,
      title: 'Huge session title',
      gitBranch: 'feature/huge',
    });
  });

  it('stops early when aborted', async () => {
    await writeSession(ID_A, lines(user('x')));
    const controller = new AbortController();
    controller.abort();
    const { sessions } = await listSessions({
      env: { CLAUDE_CONFIG_DIR: configDir },
      signal: controller.signal,
    });
    expect(sessions).toEqual([]);
  });
});

describe('snapshotSessionIds and listSessionsSince', () => {
  const env = () => ({ env: { CLAUDE_CONFIG_DIR: configDir }, homeDir: '/nonexistent' });
  const NOW = Date.now();

  it('snapshots ids without reading content, ignoring empty and non-session files', async () => {
    await writeSession(ID_A, lines(user('old')));
    await writeSession(ID_B, '');
    await fs.writeFile(path.join(projectsDir, 'notes.jsonl'), 'x');
    expect([...(await snapshotSessionIds(env()))]).toEqual([ID_A]);
  });

  it('returns only transcripts that are new since the snapshot, with cwd and branch', async () => {
    await writeSession(ID_A, lines(user('old')));
    const known = await snapshotSessionIds(env());
    await writeSession(
      ID_B,
      lines(user('fresh prompt', { cwd: '/work/pr-repo', gitBranch: 'feature/x' })),
      {
        project: '-work-pr-repo',
      },
    );
    const found = await listSessionsSince(known, NOW - 60_000, env());
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({
      id: ID_B,
      title: 'fresh prompt',
      cwd: '/work/pr-repo',
      gitBranch: 'feature/x',
    });
  });

  it('skips a known session that was merely resumed (its id is in the snapshot)', async () => {
    await writeSession(ID_A, lines(user('old')));
    const known = await snapshotSessionIds(env());
    await writeSession(ID_A, lines(user('old'), user('more')));
    expect(await listSessionsSince(known, NOW - 60_000, env())).toEqual([]);
  });

  it('skips unknown transcripts last written before the launch time', async () => {
    await writeSession(ID_C, lines(user('ancient')), { mtime: new Date(NOW - 3_600_000) });
    expect(await listSessionsSince(new Set(), NOW - 60_000, env())).toEqual([]);
  });

  it('returns several new sessions newest first, and nothing for a missing directory', async () => {
    await writeSession(ID_A, lines(user('first')), { mtime: new Date(NOW - 5000) });
    await writeSession(ID_B, lines(user('second')), { mtime: new Date(NOW - 1000) });
    const found = await listSessionsSince(new Set(), NOW - 60_000, env());
    expect(found.map((s) => s.id)).toEqual([ID_B, ID_A]);
    expect(
      await listSessionsSince(new Set(), 0, {
        env: { CLAUDE_CONFIG_DIR: path.join(configDir, 'missing') },
        homeDir: '/nonexistent',
      }),
    ).toEqual([]);
  });

  it('survives a corrupt transcript', async () => {
    await writeSession(ID_A, 'not json at all\n{broken');
    const found = await listSessionsSince(new Set(), NOW - 60_000, env());
    expect(found.map((s) => s.id)).toEqual([ID_A]);
    expect(found[0]?.title).toBe(UNTITLED);
  });
});
