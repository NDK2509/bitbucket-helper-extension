import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PROMPT_FILE_MAX_AGE_MS, writePromptFile } from '../../../src/claudeExtension/promptFiles';

let root: string;

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'bbpr-prompt-'));
});

afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

describe('writePromptFile', () => {
  it('writes the text unchanged to <stem>-<timestamp>.md in a created directory', async () => {
    const directory = path.join(root, 'storage', 'attached-comments');
    const now = new Date('2026-12-01T10:15:00.123Z');
    const file = await writePromptFile(directory, 'ws-repo-pr7', 'Fix it\n$(whoami)', now);
    expect(file).toBe(path.join(directory, 'ws-repo-pr7-20261201T101500Z.md'));
    expect(await fs.readFile(file, 'utf8')).toBe('Fix it\n$(whoami)');
  });

  it.skipIf(process.platform === 'win32')('is readable by the current user only', async () => {
    const directory = path.join(root, 'private');
    const file = await writePromptFile(directory, 'pr', 'x');
    expect((await fs.stat(file)).mode & 0o077).toBe(0);
    expect((await fs.stat(directory)).mode & 0o077).toBe(0);
  });

  it('deletes markdown files older than a week and keeps recent ones and other files', async () => {
    const directory = path.join(root, 'attached-comments');
    await fs.mkdir(directory);
    const old = path.join(directory, 'old.md');
    const recent = path.join(directory, 'recent.md');
    const other = path.join(directory, 'notes.txt');
    for (const file of [old, recent, other]) {
      await fs.writeFile(file, 'x');
    }
    const now = new Date('2026-12-01T10:00:00Z');
    const stale = new Date(now.getTime() - PROMPT_FILE_MAX_AGE_MS - 60_000);
    await fs.utimes(old, stale, stale);
    await fs.utimes(other, stale, stale);
    await fs.utimes(recent, now, now);

    await writePromptFile(directory, 'pr', 'new', now);

    const names = (await fs.readdir(directory)).sort();
    expect(names).toEqual(['notes.txt', 'pr-20261201T100000Z.md', 'recent.md']);
  });

  it('rejects when the directory cannot be created', async () => {
    const blocker = path.join(root, 'file');
    await fs.writeFile(blocker, 'x');
    await expect(writePromptFile(path.join(blocker, 'sub'), 'pr', 'x')).rejects.toThrow();
  });
});
