import * as os from 'node:os';
import * as vscode from 'vscode';
import type { Controller } from '../controller';
import { judgeCandidates, watchForNewSessions } from '../session/newSessionDiscovery';
import type { DiscoveryExpectation } from '../session/newSessionDiscovery';
import { newSessionLink } from '../session/newSession';
import { listSessionsSince } from '../session/sessionIndex';
import type { SessionSummary } from '../session/sessionIndex';
import { formatRelativeTime, shortenPath } from '../session/sessionRanking';
import type { Logger } from '../util/logger';

/** How long a new Claude Code tab is awaited: the transcript only appears once a message is sent. */
export const WATCH_WINDOW_MS = 10 * 60_000;
const WATCH_INTERVAL_MS = 5000;
const WATCH_SETTLE_MS = 5000;

export interface WatchRequest {
  prKey: string;
  prId: number;
  sourceBranch: string;
  /** Folders the new session may have run in. */
  cwds: string[];
  /** Transcript ids that existed before the tab was opened. */
  baseline: ReadonlySet<string>;
  launchedAtMs: number;
  /** Link without asking when unambiguous (`bitbucketPr.claude.newSessionAutoLink`). */
  autoLink: boolean;
  /** Session id of a link the user already agreed to replace, if any. */
  replacesSessionId: string | undefined;
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * After a new session was opened in a Claude Code extension tab, watches for its transcript
 * and links it to the PR: silently when it is the only new session, in the PR's folder and on
 * the PR's branch; otherwise after the user picks or confirms it. One watch per PR; a new
 * one replaces the old one, and everything stops on dispose.
 */
export class NewSessionWatchers implements vscode.Disposable {
  private readonly running = new Map<string, AbortController>();

  constructor(
    private readonly controller: Controller,
    private readonly log: Logger,
  ) {}

  watch(request: WatchRequest): void {
    this.running.get(request.prKey)?.abort();
    const abort = new AbortController();
    this.running.set(request.prKey, abort);
    const status = vscode.window.setStatusBarMessage(
      `$(sync~spin) Waiting for the new Claude session of PR #${request.prId} to start...`,
      WATCH_WINDOW_MS,
    );
    const expectation: DiscoveryExpectation = {
      cwds: request.cwds,
      sourceBranch: request.sourceBranch,
    };
    void watchForNewSessions({
      scan: () =>
        listSessionsSince(request.baseline, request.launchedAtMs, { signal: abort.signal }),
      expectation,
      intervalMs: WATCH_INTERVAL_MS,
      windowMs: WATCH_WINDOW_MS,
      settleMs: WATCH_SETTLE_MS,
      now: Date.now,
      sleep,
      signal: abort.signal,
    })
      .then((found) =>
        abort.signal.aborted ? undefined : this.resolve(request, expectation, found),
      )
      .catch((error: unknown) =>
        this.log.warn(
          `Looking for the new Claude session failed: ${error instanceof Error ? error.message : String(error)}`,
        ),
      )
      .finally(() => {
        status.dispose();
        if (this.running.get(request.prKey) === abort) {
          this.running.delete(request.prKey);
        }
      });
  }

  private async resolve(
    request: WatchRequest,
    expectation: DiscoveryExpectation,
    found: SessionSummary[],
  ): Promise<void> {
    const verdict = judgeCandidates(found, expectation, request.autoLink);
    this.log.info(
      `New Claude session search for ${request.prKey}: ${found.length} candidate(s), verdict ${verdict.kind}.`,
    );
    if (verdict.kind === 'none') {
      void vscode.window.showInformationMessage(
        `No new Claude session appeared for PR #${request.prId}. After you send the first message, use Link to Claude Session... to link it.`,
      );
      return;
    }
    if (verdict.kind === 'auto') {
      if (await this.link(request, verdict.session)) {
        void vscode.window
          .showInformationMessage(
            `Linked the new Claude session "${verdict.session.title}" to PR #${request.prId}.`,
            'Unlink',
          )
          .then(async (choice) => {
            if (choice === 'Unlink') {
              await this.controller.links.remove(request.prKey);
              await this.controller.persistAndNotify();
            }
          });
      }
      return;
    }
    const [first] = verdict.sessions;
    const chosen =
      verdict.sessions.length === 1 && first
        ? await this.confirmOne(request, first)
        : await this.pickOne(request, verdict.sessions);
    if (chosen && (await this.link(request, chosen))) {
      void vscode.window.showInformationMessage(
        `Linked the Claude session "${chosen.title}" to PR #${request.prId}.`,
      );
    }
  }

  private async confirmOne(
    request: WatchRequest,
    session: SessionSummary,
  ): Promise<SessionSummary | undefined> {
    const answer = await vscode.window.showInformationMessage(
      `A new Claude session started for PR #${request.prId}: "${session.title}". Link it to the pull request?`,
      'Link this session',
    );
    return answer ? session : undefined;
  }

  private async pickOne(
    request: WatchRequest,
    sessions: SessionSummary[],
  ): Promise<SessionSummary | undefined> {
    const now = Date.now();
    const picked = await vscode.window.showQuickPick(
      sessions.map((session) => ({
        label: session.title.replace(/\$\(/g, '\\$('),
        description: `${session.gitBranch ?? 'no branch'} · ${formatRelativeTime(session.modifiedAt, now)}`,
        detail: session.cwd ? shortenPath(session.cwd, os.homedir()) : undefined,
        session,
      })),
      {
        title: `Several new Claude sessions appeared. Which one belongs to PR #${request.prId}?`,
        ignoreFocusOut: true,
      },
    );
    return picked?.session;
  }

  /** Saves the link; asks first when the PR got a different link in the meantime. */
  private async link(request: WatchRequest, session: SessionSummary): Promise<boolean> {
    const current = this.controller.links.get(request.prKey);
    if (
      current &&
      current.sessionId !== session.id &&
      current.sessionId !== request.replacesSessionId
    ) {
      const answer = await vscode.window.showWarningMessage(
        `PR #${request.prId} is linked to another Claude session now. Replace that link with the new session?`,
        { modal: true, detail: `New session: "${session.title}"` },
        'Replace link',
      );
      if (!answer) {
        return false;
      }
    }
    await this.controller.links.set(
      request.prKey,
      newSessionLink(session.id, session.cwd ?? request.cwds[0] ?? '', session.title),
    );
    await this.controller.persistAndNotify();
    return true;
  }

  dispose(): void {
    for (const abort of this.running.values()) {
      abort.abort();
    }
    this.running.clear();
  }
}
