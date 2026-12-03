import * as vscode from 'vscode';
import type { MergePolicy } from '../api/mergeRule';
import type { RepoRef } from '../api/types';
import type { Role } from '../poll/pollEngine';
import type { SeedMode } from '../session/launchPlan';
import type { ExistingTabDelivery } from '../session/existingTab';
import type { OpenInMode } from '../session/openTarget';
import type { Logger } from '../util/logger';
import {
  clampIntervalSeconds,
  explicitRepositories,
  exceedsRequestBudget,
  parseDiscoveryMode,
  parseRefreshMinutes,
  parseStatusDotStyle,
  parseNotificationMode,
  parseExistingTabDelivery,
  parseOpenInMode,
  parseRepositories,
  parseRoles,
  parseSeedMode,
  parseWorkspaceSlugs,
} from './parse';
import type { DiscoveryMode, NotificationMode, StatusDotStyle } from './parse';
import { parseMergePolicy } from './mergeRules';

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
  statusDots: {
    enabled: boolean;
    style: StatusDotStyle;
    /** Minutes between approval refreshes of PRs I review. */
    reviewRefreshMinutes: number;
  };
  mergeReady: MergePolicy & {
    /** Minutes between approval and conflict refreshes of PRs I authored. */
    refreshMinutes: number;
    /** Show a notification when one of my PRs becomes ready to merge. */
    notify: boolean;
    /** Problems with the rule settings (deprecated alias, clamped values, ignored entries). */
    issues: string[];
  };
  claude: {
    command: string;
    /** Where a linked session opens: the Claude Code extension's tab, or a terminal. */
    openIn: OpenInMode;
    /** How the text reaches a session that is already open in a Claude Code tab. */
    alreadyOpenDelivery: ExistingTabDelivery;
    seedMode: SeedMode;
    seedMaxChars: number;
    seedDelayMs: number;
    /** How many of the newest local sessions the link picker reads. */
    sessionListLimit: number;
    /** Clear the attached comments of a PR once they were handed to Claude. */
    clearAttachmentsAfterSend: boolean;
    /** Link a session started from a PR to that PR without asking when it is unambiguous. */
    newSessionAutoLink: boolean;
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

/** What the user wrote for a setting in any scope; undefined when only the contributed default applies. */
function userValue(config: vscode.WorkspaceConfiguration, key: string): unknown {
  const inspected = config.inspect<unknown>(key);
  return inspected?.workspaceFolderValue ?? inspected?.workspaceValue ?? inspected?.globalValue;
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
      statusDots: {
        enabled: config.get<boolean>('statusDots.enabled', true),
        style: parseStatusDotStyle(config.get<unknown>('statusDots.style')),
        reviewRefreshMinutes: parseRefreshMinutes(
          config.get<unknown>('statusDots.reviewRefreshMinutes'),
          10,
        ),
      },
      mergeReady: this.readMergeReady(config),
      claude: {
        command: config.get<string>('claude.command', 'claude').trim() || 'claude',
        openIn: parseOpenInMode(config.get<unknown>('claude.openIn')),
        alreadyOpenDelivery: parseExistingTabDelivery(
          config.get<unknown>('claude.alreadyOpenDelivery'),
        ),
        seedMode: parseSeedMode(config.get<unknown>('claude.seedMode')),
        seedMaxChars: numberOr(config.get<unknown>('claude.seedMaxChars'), 20000, 1000),
        seedDelayMs: numberOr(config.get<unknown>('claude.seedDelayMs'), 3000, 0, 30000),
        clearAttachmentsAfterSend: config.get<boolean>('claude.clearAttachmentsAfterSend', true),
        newSessionAutoLink: config.get<boolean>('claude.newSessionAutoLink', true),
        sessionListLimit: Math.floor(
          numberOr(config.get<unknown>('claude.sessionListLimit'), 200, 10, 2000),
        ),
      },
    };
  }

  private readMergeReady(config: vscode.WorkspaceConfiguration): Settings['mergeReady'] {
    const { policy, issues } = parseMergePolicy({
      enabled: config.get<boolean>('mergeReady.enabled', true),
      requiredOnlyWhenReviewer: config.get<boolean>('mergeReady.requiredOnlyWhenReviewer', false),
      requiredApprovers: config.get<unknown>('mergeReady.requiredApprovers', ['Rikai.Thoan']),
      minApprovals: userValue(config, 'mergeReady.minApprovals'),
      minOtherApprovals: userValue(config, 'mergeReady.minOtherApprovals'),
      rules: config.get<unknown>('mergeReady.rules'),
    });
    for (const issue of issues) {
      if (!this.warnedInvalid.has(issue)) {
        this.warnedInvalid.add(issue);
        this.log.warn(issue);
      }
    }
    return {
      ...policy,
      refreshMinutes: parseRefreshMinutes(config.get<unknown>('mergeReady.refreshMinutes'), 10),
      notify: config.get<boolean>('mergeReady.notify', true),
      issues,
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
