import * as vscode from 'vscode';
import { authorizationHeader } from './api/auth';
import { BitbucketClient } from './api/client';
import { isApiError } from './api/errors';
import type { CredentialSecret, BitbucketUser } from './api/types';
import type { CredentialStore } from './auth/credentialStore';
import { discoveryEnabled, explicitRepositories } from './config/parse';
import type { StatusDotStyle } from './config/parse';
import { selfRequiredIssues } from './config/mergeRules';
import type { Settings, SettingsReader } from './config/settings';
import { DiscoveryNotices } from './discoveryNotices';
import { WorkspaceDirectory } from './discovery/workspaceDirectory';
import { PollEngine } from './poll/pollEngine';
import { PollScheduler } from './poll/scheduler';
import type { PollOutcome } from './poll/scheduler';
import { mergeReadyMessage, mergeReadyNotificationsOn, summarizeActivity } from './poll/summary';
import { AttachmentStore, liveViewOf } from './session/attachments';
import { LinkStore, resolveSessionLink } from './session/link';
import { StateStore } from './state/stateStore';
import type { NewActivity } from './state/types';
import type { Logger } from './util/logger';
import { buildTree } from './views/treeModel';
import type { PollProblem, TreeNode } from './views/treeModel';

/** Approval and conflict answers younger than this are not refetched when the view is revealed. */
export const STATUS_REVEAL_MIN_AGE_MS = 2 * 60_000;

/**
 * Owns the runtime objects (client, engine, scheduler, state) and exposes what the UI
 * needs. VS Code specifics live here and in the thin command/view layers; the logic it
 * orchestrates is in unit-tested pure modules.
 */
export class Controller implements vscode.Disposable {
  readonly client: BitbucketClient;
  readonly engine: PollEngine;
  readonly store: StateStore;
  readonly links: LinkStore;
  /** Threads attached for the next Claude session (ids only, persisted in globalState). */
  readonly attachments: AttachmentStore;
  private readonly scheduler: PollScheduler;
  private readonly notices: DiscoveryNotices;
  private readonly changed = new vscode.EventEmitter<void>();
  readonly onDidChange = this.changed.event;

  private signedIn = false;
  private problem: PollProblem | undefined;
  private lastUpdated: Date | undefined;
  private authToastShown = false;
  private isViewVisible: () => boolean = () => false;

  constructor(
    context: vscode.ExtensionContext,
    private readonly credentials: CredentialStore,
    private readonly settings: SettingsReader,
    private readonly log: Logger,
  ) {
    this.store = new StateStore(context.globalState, log);
    this.links = new LinkStore(context.globalState);
    this.attachments = new AttachmentStore(context.globalState);
    this.client = new BitbucketClient({ getAuthorization: () => credentials.getAuthorization() });
    this.notices = new DiscoveryNotices(context.globalState);
    this.engine = new PollEngine(
      this.client,
      this.store,
      () => {
        const s = settings.read();
        return {
          repositories: explicitRepositories(s.discovery.mode, s.repositories),
          includeRoles: s.includeRoles,
          mergePolicy: s.mergeReady,
          statusDots: {
            enabled: s.statusDots.enabled,
            reviewRefreshMs: s.statusDots.reviewRefreshMinutes * 60_000,
            mergeRefreshMs: s.mergeReady.refreshMinutes * 60_000,
          },
          discovery: {
            enabled: discoveryEnabled(s.discovery.mode),
            includeWorkspaces: s.discovery.includeWorkspaces,
            excludeWorkspaces: s.discovery.excludeWorkspaces,
            workspaceListTtlHours: s.discovery.repoListTtlHours,
          },
        };
      },
      log,
      new WorkspaceDirectory(this.client, context.globalState, log),
    );
    this.scheduler = new PollScheduler({
      runPoll: (signal) => this.runPoll(signal),
      getIntervalMs: () => settings.read().pollIntervalSeconds * 1000,
      log,
    });
  }

  get isSignedIn(): boolean {
    return this.signedIn;
  }

  setViewVisibilityProbe(probe: () => boolean): void {
    this.isViewVisible = probe;
  }

  /** Reads stored credentials and, when present, schedules the first poll (non-blocking). */
  async initialize(): Promise<void> {
    this.signedIn = (await this.credentials.get()) !== undefined;
    await this.updateContextKeys();
    if (this.signedIn) {
      this.scheduler.start(2000); // NFR-P1: no network call on the activation path
    }
    this.changed.fire();
  }

  /** Validates credentials against `GET /user` without storing anything. */
  async validate(secret: CredentialSecret): Promise<BitbucketUser> {
    const probe = new BitbucketClient({
      getAuthorization: async () => authorizationHeader(secret),
    });
    return probe.getCurrentUser();
  }

  async completeSignIn(secret: CredentialSecret, user: BitbucketUser): Promise<void> {
    await this.credentials.save(secret);
    this.store.setIdentity(user);
    await this.store.flush();
    this.signedIn = true;
    this.problem = undefined;
    this.authToastShown = false;
    this.notices.reset();
    await this.engine.resetDiscovery(true);
    await this.updateContextKeys();
    this.scheduler.start(500);
    this.changed.fire();
  }

  async signOut(): Promise<void> {
    this.scheduler.stop();
    await this.credentials.clear();
    await this.engine.clearSnapshots();
    this.signedIn = false;
    this.problem = undefined;
    this.lastUpdated = undefined;
    await this.updateContextKeys();
    this.changed.fire();
  }

  /** Manual refresh with a progress notification; debounced by the scheduler. */
  async refresh(): Promise<void> {
    if (!this.signedIn) {
      return;
    }
    this.engine.expireStatus(0); // approvals and conflicts are asked again, whatever their age
    await vscode.window.withProgress(
      { location: { viewId: 'bitbucketPr.pullRequests' }, title: 'Refreshing pull requests' },
      () => this.scheduler.refresh(),
    );
  }

  /**
   * The sidebar was revealed or the window regained focus after a while: approvals and
   * conflicts older than `STATUS_REVEAL_MIN_AGE_MS` are asked again (debounced like a
   * manual refresh), so an approval made in the browser shows up quickly.
   */
  refreshStatusOnReturn(): void {
    if (!this.signedIn || !this.settings.read().statusDots.enabled) {
      return;
    }
    this.engine.expireStatus(STATUS_REVEAL_MIN_AGE_MS);
    void this.scheduler.refresh();
  }

  /** Re-probes discovery with a fresh workspace list, then polls (command: rescan). */
  async rescanDiscovery(): Promise<void> {
    if (!this.signedIn) {
      return;
    }
    this.notices.reset();
    await this.engine.resetDiscovery(true);
    await this.refresh();
  }

  /** Called when repository/interval/role/discovery settings change; caches are kept. */
  async onSettingsChanged(): Promise<void> {
    await this.engine.resetDiscovery(false);
    await this.updateContextKeys();
    if (this.signedIn) {
      this.scheduler.start(1000);
    }
    this.changed.fire();
  }

  async persistAndNotify(): Promise<void> {
    await this.store.flush();
    await this.updateContextKeys();
    this.changed.fire();
  }

  currentSettings(): Settings {
    return this.settings.read();
  }

  buildTreeNodes(): TreeNode[] {
    const settings = this.settings.read();
    return buildTree({
      signedIn: this.signedIn,
      hasSources: hasSources(settings),
      polledOnce: this.engine.polledOnce,
      snapshots: this.engine.getSnapshots(),
      discovery: this.engine.getDiscoveryStatus(),
      unresolvedReviewerChecks: this.engine.unresolvedReviewerChecks,
      sourceReports: this.engine.getSourceReports(),
      read: this.store,
      hideResolved: settings.hideResolved,
      statusDotsEnabled: settings.statusDots.enabled,
      mergeRuleIssues: this.mergeRuleIssues(settings),
      isLinked: (prKey) => this.hasLink(prKey),
      attachments: {
        isAttached: (prKey, rootCommentId) => this.attachments.has(prKey, rootCommentId),
      },
      linkTitle: (prKey) => this.links.get(prKey)?.title,
      ...(this.problem ? { problem: this.problem } : {}),
      ...(this.lastUpdated ? { lastUpdated: this.lastUpdated } : {}),
    });
  }

  /** Problems with the merge-ready rule settings, including ones only the signed-in identity reveals. */
  private mergeRuleIssues(settings: Settings): string[] {
    return settings.mergeReady.enabled
      ? [
          ...settings.mergeReady.issues,
          ...selfRequiredIssues(settings.mergeReady, this.store.identity),
        ]
      : [];
  }

  dotStyle(): StatusDotStyle {
    return this.settings.read().statusDots.style;
  }

  unreadTotal(): number {
    const keys = this.engine.getSnapshots().flatMap((s) => s.prs.map((p) => p.key));
    return this.store.unreadTotal(keys);
  }

  /** True when a link exists (manual, or a marker in the cached PR description). */
  hasLink(prKey: string): boolean {
    const description = this.engine.findPr(prKey)?.pr.description ?? '';
    return resolveSessionLink(this.links.get(prKey), description) !== undefined;
  }

  dispose(): void {
    this.scheduler.dispose();
    this.changed.dispose();
  }

  private async runPoll(signal: AbortSignal): Promise<PollOutcome> {
    try {
      const result = await this.engine.pollOnce(signal);
      this.problem = undefined;
      this.authToastShown = false;
      this.lastUpdated = new Date();
      await this.attachments.prune(liveViewOf(this.engine.getSnapshots()));
      await this.updateContextKeys();
      this.changed.fire();
      this.notify(result.activity);
      this.notifyMergeReady(result.mergeReady);
      this.notices.afterPoll(this.engine.getDiscoveryStatus());
      return { ok: true, nearLimit: result.nearLimit };
    } catch (error) {
      return this.handlePollError(error);
    }
  }

  private handlePollError(error: unknown): PollOutcome {
    if (!isApiError(error)) {
      this.log.error('Poll failed with an unexpected error.');
      this.problem = { kind: 'other', message: 'Unexpected error while polling. See the log.' };
      this.changed.fire();
      return { ok: false, reason: 'other' };
    }
    this.log.warn(`Poll failed: ${error.kind}${error.status ? ` (HTTP ${error.status})` : ''}`);
    if (error.kind === 'aborted') {
      return { ok: false, reason: 'transient' };
    }

    let outcome: PollOutcome;
    switch (error.kind) {
      case 'auth':
        this.problem = { kind: 'auth', message: 'Sign-in failed or expired' };
        this.promptReSignIn();
        outcome = { ok: false, reason: 'auth' };
        break;
      case 'rateLimited':
        this.problem = {
          kind: 'rateLimited',
          message: 'Rate limited by Bitbucket; retrying later',
        };
        outcome = {
          ok: false,
          reason: 'rateLimited',
          ...(error.retryAfterMs !== undefined ? { retryAfterMs: error.retryAfterMs } : {}),
        };
        break;
      case 'network':
      case 'timeout':
      case 'server':
        this.problem = {
          kind: 'offline',
          message: `Offline or Bitbucket unavailable; last updated ${this.lastUpdated?.toLocaleTimeString() ?? 'never'}. Retrying`,
        };
        outcome = { ok: false, reason: 'transient' };
        break;
      default:
        this.problem = { kind: 'other', message: error.message };
        outcome = { ok: false, reason: 'other' };
    }
    this.changed.fire();
    return outcome;
  }

  private promptReSignIn(): void {
    if (this.authToastShown) {
      return;
    }
    this.authToastShown = true;
    void vscode.window
      .showWarningMessage('Bitbucket rejected the stored credentials. Sign in again.', 'Sign In')
      .then((choice) =>
        choice ? vscode.commands.executeCommand('bitbucket-pr.signIn') : undefined,
      );
  }

  private notify(activity: NewActivity): void {
    const mode = this.settings.read().notifications;
    const summary = summarizeActivity(activity, mode, (key) => this.engine.findPr(key)?.pr.id);
    if (!summary || this.isViewVisible()) {
      return;
    }
    const singleKey = summary.prKeys.length === 1 ? summary.prKeys[0] : undefined;
    const actions = singleKey ? ['Show', 'Open Claude Code Session'] : ['Show'];
    void vscode.window.showInformationMessage(summary.message, ...actions).then((choice) => {
      if (choice === 'Show') {
        return vscode.commands.executeCommand('workbench.view.extension.bitbucketPr');
      }
      if (choice === 'Open Claude Code Session' && singleKey) {
        return vscode.commands.executeCommand('bitbucket-pr.openClaudeSession', {
          prKey: singleKey,
        });
      }
      return undefined;
    });
  }

  /**
   * One toast for the PRs I authored that just became ready to merge (the engine reports
   * each once). It is shown whether or not the sidebar is visible: the dot may be out of sight.
   */
  private notifyMergeReady(prKeys: string[]): void {
    const { mergeReady, notifications } = this.settings.read();
    if (prKeys.length === 0 || !mergeReadyNotificationsOn(notifications, mergeReady.notify)) {
      return;
    }
    const prs = prKeys.flatMap((key) => {
      const snapshot = this.engine.findPr(key);
      return snapshot ? [{ key, id: snapshot.pr.id, title: snapshot.pr.title }] : [];
    });
    const message = mergeReadyMessage(prs);
    const [only] = prs;
    if (!message || !only) {
      return;
    }
    const actions = prs.length === 1 ? ['Open in browser', 'Dismiss'] : ['Show', 'Dismiss'];
    void vscode.window.showInformationMessage(message, ...actions).then((choice) => {
      if (choice === 'Open in browser') {
        return vscode.commands.executeCommand('bitbucket-pr.openInBitbucket', { prKey: only.key });
      }
      if (choice === 'Show') {
        return vscode.commands.executeCommand('workbench.view.extension.bitbucketPr');
      }
      return undefined;
    });
  }

  private async updateContextKeys(): Promise<void> {
    const settings = this.settings.read();
    const hasPrs = this.engine.getSnapshots().some((s) => s.prs.length > 0);
    await Promise.all([
      vscode.commands.executeCommand('setContext', 'bitbucketPr.signedIn', this.signedIn),
      vscode.commands.executeCommand('setContext', 'bitbucketPr.hasSources', hasSources(settings)),
      vscode.commands.executeCommand('setContext', 'bitbucketPr.hasPolled', this.engine.polledOnce),
      vscode.commands.executeCommand('setContext', 'bitbucketPr.hasPullRequests', hasPrs),
    ]);
  }
}

/** True when at least one explicit repository is polled or discovery is on. */
function hasSources(settings: Settings): boolean {
  return (
    explicitRepositories(settings.discovery.mode, settings.repositories).length > 0 ||
    discoveryEnabled(settings.discovery.mode)
  );
}
