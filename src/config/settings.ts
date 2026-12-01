import * as vscode from 'vscode';
import type { RepoRef } from '../api/types';
import type { Role } from '../poll/pollEngine';
import type { SeedMode } from '../session/launchPlan';
import type { OpenInMode } from '../session/openTarget';
import type { Logger } from '../util/logger';
import {
  clampIntervalSeconds,
  explicitRepositories,
  exceedsRequestBudget,
  parseDiscoveryMode,
  parseNotificationMode,
  parseOpenInMode,
  parseRepositories,
  parseRoles,
  parseSeedMode,
  parseWorkspaceSlugs,
} from './parse';
import type { DiscoveryMode, NotificationMode } from './parse';

export interface Settings {
  /** As configured; in mode `auto` they are ignored (see `explicitRepositories`). */
  repositories: RepoRef[];
  discovery: {
    mode: DiscoveryMode;
    includeWorkspaces: string[];
    excludeWorkspaces: string[];
    /** Lifetime of the cached workspace list. */
    repoListTtlHours: number;
  };
  pollIntervalSeconds: number;
  notifications: NotificationMode;
  hideResolved: boolean;
  includeRoles: Role[];
  claude: {
    command: string;
    /** Where a linked session opens: the Claude Code extension's tab, or a terminal. */
    openIn: OpenInMode;
    seedMode: SeedMode;
    seedMaxChars: number;
    seedDelayMs: number;
    /** How many of the newest local sessions the link picker reads. */
    sessionListLimit: number;
  };
}

function numberOr(
  value: unknown,
  fallback: number,
  min: number,
  max = Number.MAX_SAFE_INTEGER,
): number {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.min(Math.max(value, min), max)
    : fallback;
}

/** Typed access to `bitbucketPr.*`. Warnings (invalid entries, clamping) are logged once. */
export class SettingsReader {
  private warnedInvalid = new Set<string>();
  private warnedClamp = false;
  private warnedBudget = false;

  constructor(private readonly log: Logger) {}

  read(): Settings {
    const config = vscode.workspace.getConfiguration('bitbucketPr');

    const { repos, invalid } = parseRepositories(config.get<unknown>('repositories', []));
    for (const entry of invalid) {
      if (!this.warnedInvalid.has(entry)) {
        this.warnedInvalid.add(entry);
        this.log.warn(
          'Ignoring an invalid entry in bitbucketPr.repositories (expected workspace/repo_slug).',
        );
      }
    }

    const interval = clampIntervalSeconds(config.get<unknown>('pollIntervalSeconds'));
    if (interval.clamped && !this.warnedClamp) {
      this.warnedClamp = true;
      this.log.warn('bitbucketPr.pollIntervalSeconds is below the 30 s minimum; using 30 s.');
    }

    return {
      repositories: repos,
      discovery: {
        mode: parseDiscoveryMode(config.get<unknown>('discovery.mode')),
        includeWorkspaces: parseWorkspaceSlugs(config.get<unknown>('discovery.includeWorkspaces')),
        excludeWorkspaces: parseWorkspaceSlugs(config.get<unknown>('discovery.excludeWorkspaces')),
        repoListTtlHours: numberOr(config.get<unknown>('discovery.repoListTtlHours'), 24, 1, 168),
      },
      pollIntervalSeconds: interval.seconds,
      notifications: parseNotificationMode(config.get<unknown>('notifications')),
      hideResolved: config.get<boolean>('hideResolved', true),
      includeRoles: parseRoles(config.get<unknown>('includeRoles')),
      claude: {
        command: config.get<string>('claude.command', 'claude').trim() || 'claude',
        openIn: parseOpenInMode(config.get<unknown>('claude.openIn')),
        seedMode: parseSeedMode(config.get<unknown>('claude.seedMode')),
        seedMaxChars: numberOr(config.get<unknown>('claude.seedMaxChars'), 20000, 1000),
        seedDelayMs: numberOr(config.get<unknown>('claude.seedDelayMs'), 3000, 0, 30000),
        sessionListLimit: Math.floor(
          numberOr(config.get<unknown>('claude.sessionListLimit'), 200, 10, 2000),
        ),
      },
    };
  }

  /** True once per session when the interval x repos would use over 60% of the hourly budget. */
  shouldWarnAboutBudget(settings: Settings): boolean {
    if (
      this.warnedBudget ||
      !exceedsRequestBudget(
        explicitRepositories(settings.discovery.mode, settings.repositories).length,
        settings.pollIntervalSeconds,
      )
    ) {
      return false;
    }
    this.warnedBudget = true;
    return true;
  }
}
