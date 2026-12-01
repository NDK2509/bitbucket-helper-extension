import type { RepoRef } from '../api/types';
import type { Role } from '../poll/pollEngine';
import type { ExistingTabDelivery } from '../session/existingTab';
import type { SeedMode } from '../session/launchPlan';
import type { OpenInMode } from '../session/openTarget';

export type DiscoveryMode = 'explicit' | 'auto' | 'both';

export type NotificationMode = 'all' | 'prsOnly' | 'commentsOnly' | 'off';

export const MIN_INTERVAL_SECONDS = 30;
export const DEFAULT_INTERVAL_SECONDS = 120;

const SLUG = '[A-Za-z0-9][A-Za-z0-9._-]*';
const REPO_RE = new RegExp(`^(${SLUG})/(${SLUG})$`);

export function parseRepoRef(value: string): RepoRef | undefined {
  const match = REPO_RE.exec(value.trim());
  return match?.[1] && match[2] ? { workspace: match[1], slug: match[2] } : undefined;
}

/** Valid, de-duplicated (case-insensitive) repositories; `invalid` lists rejected entries. */
export function parseRepositories(values: unknown): { repos: RepoRef[]; invalid: string[] } {
  const repos: RepoRef[] = [];
  const invalid: string[] = [];
  const seen = new Set<string>();
  for (const value of Array.isArray(values) ? values : []) {
    const ref = typeof value === 'string' ? parseRepoRef(value) : undefined;
    if (!ref) {
      invalid.push(String(value));
      continue;
    }
    const id = `${ref.workspace}/${ref.slug}`.toLowerCase();
    if (!seen.has(id)) {
      seen.add(id);
      repos.push(ref);
    }
  }
  return { repos, invalid };
}

/** Clamps to the minimum; `clamped` tells the caller to log a one-time warning. */
export function clampIntervalSeconds(value: unknown): { seconds: number; clamped: boolean } {
  const n = typeof value === 'number' && Number.isFinite(value) ? value : DEFAULT_INTERVAL_SECONDS;
  return n < MIN_INTERVAL_SECONDS
    ? { seconds: MIN_INTERVAL_SECONDS, clamped: true }
    : { seconds: n, clamped: false };
}

/**
 * Requests per hour if every poll costs one list call per repo. Warn above 60% of the
 * 1,000/hour baseline.
 */
export function exceedsRequestBudget(repoCount: number, intervalSeconds: number): boolean {
  return repoCount * (3600 / intervalSeconds) > 600;
}

export function parseRoles(value: unknown): Role[] {
  const roles = (Array.isArray(value) ? value : []).filter(
    (r): r is Role => r === 'author' || r === 'reviewer',
  );
  return roles.length > 0 ? [...new Set(roles)] : ['author', 'reviewer'];
}

/** Unknown values fall back to the default `both`. */
export function parseDiscoveryMode(value: unknown): DiscoveryMode {
  return value === 'explicit' || value === 'auto' ? value : 'both';
}

/** Explicit repositories that are actually polled: none in mode `auto` (the list is ignored, not modified). */
export function explicitRepositories(mode: DiscoveryMode, repositories: RepoRef[]): RepoRef[] {
  return mode === 'auto' ? [] : repositories;
}

/** Whether the poll asks Bitbucket which workspaces I belong to (modes `auto` and `both`). */
export function discoveryEnabled(mode: DiscoveryMode): boolean {
  return mode !== 'explicit';
}

/** Trimmed, non-empty, case-insensitively de-duplicated workspace slugs; junk is dropped. */
export function parseWorkspaceSlugs(values: unknown): string[] {
  const seen = new Set<string>();
  const slugs: string[] = [];
  for (const value of Array.isArray(values) ? values : []) {
    const slug = typeof value === 'string' ? value.trim() : '';
    if (slug && !seen.has(slug.toLowerCase())) {
      seen.add(slug.toLowerCase());
      slugs.push(slug);
    }
  }
  return slugs;
}

export function parseNotificationMode(value: unknown): NotificationMode {
  return value === 'prsOnly' || value === 'commentsOnly' || value === 'off' ? value : 'all';
}

export function parseOpenInMode(value: unknown): OpenInMode {
  return value === 'extension' || value === 'terminal' ? value : 'auto';
}

export function parseExistingTabDelivery(value: unknown): ExistingTabDelivery {
  return value === 'paste' || value === 'clipboard' ? value : 'mention';
}

export function parseSeedMode(value: unknown): SeedMode {
  return value === 'argument' || value === 'clipboard' || value === 'none' ? value : 'terminalText';
}

export type StatusDotStyle = 'dot' | 'shape';

/** Unknown values fall back to the plain coloured dot. */
export function parseStatusDotStyle(value: unknown): StatusDotStyle {
  return value === 'shape' ? 'shape' : 'dot';
}

/** Whole minutes, at least `min`; anything else falls back to the default. */
export function parseRefreshMinutes(value: unknown, fallback: number, min = 2): number {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.min(Math.max(Math.floor(value), min), 24 * 60)
    : fallback;
}
