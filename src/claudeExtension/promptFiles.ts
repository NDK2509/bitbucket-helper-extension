import * as fs from 'node:fs/promises';
import * as path from 'node:path';

/** Prompt files older than this are deleted the next time one is written. */
export const PROMPT_FILE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

function timestamp(now: Date): string {
  return now
    .toISOString()
    .replace(/\.\d+Z$/, 'Z')
    .replace(/[-:]/g, '');
}

async function pruneOld(directory: string, now: Date): Promise<void> {
  try {
    for (const name of await fs.readdir(directory)) {
      if (!name.endsWith('.md')) {
        continue;
      }
      const file = path.join(directory, name);
      const { mtimeMs } = await fs.stat(file);
      if (now.getTime() - mtimeMs > PROMPT_FILE_MAX_AGE_MS) {
        await fs.rm(file, { force: true });
      }
    }
  } catch {
    // Cleanup is best effort; a leftover file is harmless.
  }
}

/**
 * Writes the prompt to `<directory>/<stem>-<timestamp>.md`, readable by the current user
 * only, so Claude Code can be pointed at it with an @-mention. The directory belongs to the
 * extension (its global storage), not to the user's repository. Returns the absolute path.
 */
export async function writePromptFile(
  directory: string,
  stem: string,
  text: string,
  now: Date = new Date(),
): Promise<string> {
  await fs.mkdir(directory, { recursive: true, mode: 0o700 });
  await pruneOld(directory, now);
  const file = path.join(directory, `${stem}-${timestamp(now)}.md`);
  await fs.writeFile(file, text, { encoding: 'utf8', mode: 0o600 });
  return file;
}
