import * as path from 'node:path';
import type { SessionLink } from './link';

/** True when `child` is `parent` or lies below it (no `..` escape, no prefix-sibling match). */
export function isInside(child: string, parent: string): boolean {
  const relative = path.relative(path.resolve(parent), path.resolve(child));
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

/** True when both paths name the same directory (case-insensitive on Windows). */
export function sameDirectory(
  a: string,
  b: string,
  platform: NodeJS.Platform = process.platform,
): boolean {
  const fold = (value: string): string =>
    platform === 'win32' ? path.resolve(value).toLowerCase() : path.resolve(value);
  return fold(a) === fold(b);
}

/**
 * Picks the terminal working directory. A manual link's cwd was chosen by the user and
 * is used as-is. A directory that only came from a PR description (other people can edit
 * it) is used only when it lies inside an open workspace folder; otherwise the first
 * workspace folder is used.
 */
export function chooseCwd(
  link: SessionLink | undefined,
  workspaceFolders: string[],
): string | undefined {
  if (link?.cwd) {
    if (link.source === 'manual') {
      return link.cwd;
    }
    if (workspaceFolders.some((folder) => isInside(link.cwd as string, folder))) {
      return link.cwd;
    }
  }
  return workspaceFolders[0];
}
