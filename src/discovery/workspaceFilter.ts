import type { WorkspaceRef } from '../api/types';

export interface WorkspaceFilter {
  /** Empty means "all my workspaces". */
  include: string[];
  /** Wins over `include`. */
  exclude: string[];
}

/** Applies include/exclude (case-insensitive slugs), keeping the input order. */
export function filterWorkspaces(
  workspaces: WorkspaceRef[],
  filter: WorkspaceFilter,
): WorkspaceRef[] {
  const include = new Set(filter.include.map((s) => s.toLowerCase()));
  const exclude = new Set(filter.exclude.map((s) => s.toLowerCase()));
  return workspaces.filter((w) => {
    const slug = w.slug.toLowerCase();
    return !exclude.has(slug) && (include.size === 0 || include.has(slug));
  });
}
