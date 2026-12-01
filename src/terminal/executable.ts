import * as fs from 'node:fs';
import * as path from 'node:path';

function isExecutableFile(candidate: string, platform: NodeJS.Platform): boolean {
  try {
    if (!fs.statSync(candidate).isFile()) {
      return false;
    }
    if (platform !== 'win32') {
      fs.accessSync(candidate, fs.constants.X_OK);
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * Finds the program that `command` names: either a path, or a bare name looked up on
 * PATH. Returns an absolute path, or undefined when it cannot be found.
 */
export function findExecutable(
  command: string,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): string | undefined {
  const extensions =
    platform === 'win32' ? ['', ...(env.PATHEXT ?? '.EXE;.CMD;.BAT').split(';')] : [''];
  const hasDirectory = command.includes('/') || (platform === 'win32' && command.includes('\\'));
  const directories = hasDirectory
    ? [path.dirname(command)]
    : (env.PATH ?? '').split(path.delimiter).filter(Boolean);
  const name = hasDirectory ? path.basename(command) : command;

  for (const directory of directories) {
    for (const extension of extensions) {
      const candidate = path.resolve(directory, `${name}${extension}`);
      if (isExecutableFile(candidate, platform)) {
        return candidate;
      }
    }
  }
  return undefined;
}
