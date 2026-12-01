import * as vscode from 'vscode';
import { shouldShowFirstRunNotice } from './discovery/firstRunNotice';
import type { DiscoveryStatus } from './poll/pollEngine';

const NOTICE_KEY = 'bitbucketPr.discovery.noticeShownForWorkspaces';
const TOKEN_HELP_URL = 'https://support.atlassian.com/bitbucket-cloud/docs/api-token-permissions/';

/**
 * The two discovery notifications: the scope-degradation notice (US-055) and the
 * first-run notice (US-062). Neither repeats; both only offer choices, nothing is changed
 * without a click.
 */
export class DiscoveryNotices {
  private scopeNoticeShown = false;

  constructor(private readonly storage: vscode.Memento) {}

  /** Allows the scope notice again (rescan, sign-in). */
  reset(): void {
    this.scopeNoticeShown = false;
  }

  afterPoll(status: DiscoveryStatus): void {
    if (status.state === 'unavailable') {
      this.showScopeNotice();
    } else if (
      status.state === 'active' &&
      status.workspaceCount > 0 &&
      shouldShowFirstRunNotice(this.storage.get<number>(NOTICE_KEY), status.workspaceCount)
    ) {
      void this.storage.update(NOTICE_KEY, status.workspaceCount);
      this.showFirstRunNotice(status.workspaceCount);
    }
  }

  private showScopeNotice(): void {
    if (this.scopeNoticeShown) {
      return;
    }
    this.scopeNoticeShown = true;
    void vscode.window
      .showWarningMessage(
        'Bitbucket PR Assistant: finding your pull requests across workspaces needs the token scope read:workspace:bitbucket. Only the repositories you listed are polled for now.',
        'Open token help',
        'Use explicit only',
      )
      .then(async (choice) => {
        if (choice === 'Open token help') {
          await vscode.env.openExternal(vscode.Uri.parse(TOKEN_HELP_URL));
        } else if (choice === 'Use explicit only') {
          await setExplicitOnly();
        }
      });
  }

  private showFirstRunNotice(workspaceCount: number): void {
    void vscode.window
      .showInformationMessage(
        `Bitbucket PR Assistant found ${workspaceCount} workspace(s) and now lists the open pull requests you authored in all of them (one request per workspace per poll). Pull requests where you are only a reviewer are still found only in repositories listed in bitbucketPr.repositories.`,
        'Choose workspaces',
        'Use explicit only',
      )
      .then(async (choice) => {
        if (choice === 'Choose workspaces') {
          await vscode.commands.executeCommand(
            'workbench.action.openSettings',
            'bitbucketPr.discovery',
          );
        } else if (choice === 'Use explicit only') {
          await setExplicitOnly();
        }
      });
  }
}

function setExplicitOnly(): Thenable<void> {
  return vscode.workspace
    .getConfiguration('bitbucketPr')
    .update('discovery.mode', 'explicit', vscode.ConfigurationTarget.Global);
}
