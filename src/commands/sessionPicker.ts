import * as os from 'node:os';
import * as vscode from 'vscode';
import { listSessions } from '../session/sessionIndex';
import type { SessionSummary } from '../session/sessionIndex';
import { buildPickerEntries } from '../session/sessionPickerModel';
import type { SessionEntry } from '../session/sessionPickerModel';
import { rankSessions } from '../session/sessionRanking';
import type { RankedSession } from '../session/sessionRanking';
import type { Logger } from '../util/logger';

export interface PickerRequest {
  title: string;
  sourceBranch: string;
  workspaceFolders: string[];
  limit: number;
  /** Adds a first row that starts a new session instead of linking an existing one. */
  offerNew: boolean;
}

export type PickerResult =
  | { kind: 'session'; session: SessionSummary }
  | { kind: 'manual'; known: SessionSummary[] }
  | { kind: 'new' };

type PickerItem = vscode.QuickPickItem &
  (
    | { action: 'session'; entry: SessionEntry }
    | { action: 'manual' }
    | { action: 'new' }
    | { action: 'separator' }
  );

const NEW_ITEM: PickerItem = {
  action: 'new',
  label: '$(add) Start a new Claude session for this PR',
  description: 'in the folder of the PR repository, with the PR context in its input',
  alwaysShow: true,
};

const MANUAL_ITEM: PickerItem = {
  action: 'manual',
  label: '$(edit) Enter session ID manually...',
  description: 'paste a UUID from "claude --resume" or $CLAUDE_CODE_SESSION_ID',
  alwaysShow: true,
};

/**
 * Lists local Claude Code sessions in a QuickPick (ranked by PR branch, then workspace,
 * then recency) and returns the chosen one, or the manual-entry fallback. Reads only
 * transcript heads/tails on this machine; only titles are displayed.
 */
export async function pickClaudeSession(
  request: PickerRequest,
  log: Logger,
): Promise<PickerResult | undefined> {
  const pick = vscode.window.createQuickPick<PickerItem>();
  pick.title = request.title;
  pick.placeholder = 'Type to filter by title, branch or folder';
  pick.matchOnDescription = true;
  pick.matchOnDetail = true;
  pick.ignoreFocusOut = true;
  pick.busy = true;
  const leading: PickerItem[] = request.offerNew ? [NEW_ITEM] : [];
  pick.items = [...leading, MANUAL_ITEM];

  const abort = new AbortController();
  const homeDir = os.homedir();
  const hasWorkspace = request.workspaceFolders.length > 0;
  let ranked: RankedSession[] = [];
  let onlyWorkspace = false;

  const filterButton = (): vscode.QuickInputButton => ({
    iconPath: new vscode.ThemeIcon(onlyWorkspace ? 'folder-opened' : 'folder'),
    tooltip: onlyWorkspace
      ? 'Showing this workspace and PR branch matches only. Click to show all sessions.'
      : 'Show only sessions from this workspace (and PR branch matches)',
  });

  const render = (): void => {
    const entries = buildPickerEntries(ranked, { onlyWorkspace, nowMs: Date.now(), homeDir });
    const items: PickerItem[] = entries.map((entry) =>
      entry.kind === 'separator'
        ? { label: entry.label, kind: vscode.QuickPickItemKind.Separator, action: 'separator' }
        : {
            action: 'session',
            entry,
            label: entry.label,
            description: entry.description,
            detail: entry.detail,
          },
    );
    pick.items = [...leading, ...items, MANUAL_ITEM];
  };

  if (hasWorkspace) {
    pick.buttons = [filterButton()];
  }

  return new Promise<PickerResult | undefined>((resolve) => {
    let result: PickerResult | undefined;

    pick.onDidTriggerButton(() => {
      onlyWorkspace = !onlyWorkspace;
      pick.buttons = [filterButton()];
      render();
    });
    pick.onDidAccept(() => {
      const selected = pick.selectedItems[0];
      if (selected?.action === 'session') {
        result = { kind: 'session', session: selected.entry.ranked.session };
      } else if (selected?.action === 'manual') {
        result = { kind: 'manual', known: ranked.map((r) => r.session) };
      } else if (selected?.action === 'new') {
        result = { kind: 'new' };
      }
      if (result) {
        pick.hide();
      }
    });
    pick.onDidHide(() => {
      abort.abort();
      pick.dispose();
      resolve(result);
    });
    pick.show();

    void listSessions({ limit: request.limit, signal: abort.signal })
      .then((listing) => {
        if (abort.signal.aborted) {
          return;
        }
        ranked = rankSessions(listing.sessions, {
          sourceBranch: request.sourceBranch,
          workspaceFolders: request.workspaceFolders,
        });
        log.info(
          `Found ${listing.totalFound} Claude Code session file(s); showing the newest ${ranked.length}.`,
        );
        pick.placeholder =
          ranked.length === 0
            ? 'No local Claude Code sessions found. Enter a session ID manually.'
            : 'Type to filter by title, branch or folder';
        render();
      })
      .catch(() => {
        log.warn('Could not list local Claude Code sessions; manual entry is still available.');
      })
      .finally(() => {
        if (!abort.signal.aborted) {
          pick.busy = false;
        }
      });
  });
}
