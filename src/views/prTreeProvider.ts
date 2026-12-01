import * as vscode from 'vscode';
import type { StatusDotStyle } from '../config/parse';
import type { PrStatus } from './prStatus';
import { contextValueOf } from './treeModel';
import type { TreeNode } from './treeModel';

/**
 * Status dots use contributed theme colours (defaults: the charts palette) so themes and
 * users can override them. The `shape` style differs by glyph as well as hue, for
 * colour-blind users.
 */
const DOT_COLOR: Record<PrStatus, string> = {
  red: 'bitbucketPr.statusDot.red',
  yellow: 'bitbucketPr.statusDot.yellow',
  green: 'bitbucketPr.statusDot.green',
};
const SHAPE_ICON: Record<PrStatus, string> = {
  red: 'error',
  yellow: 'warning',
  green: 'pass-filled',
};

function statusIcon(status: PrStatus, style: StatusDotStyle): vscode.ThemeIcon {
  return new vscode.ThemeIcon(
    style === 'shape' ? SHAPE_ICON[status] : 'circle-filled',
    new vscode.ThemeColor(DOT_COLOR[status]),
  );
}

const STATUS_ICONS: Record<Extract<TreeNode, { type: 'status' }>['icon'], vscode.ThemeIcon> = {
  info: new vscode.ThemeIcon('info'),
  warning: new vscode.ThemeIcon('warning', new vscode.ThemeColor('list.warningForeground')),
  error: new vscode.ThemeIcon('error', new vscode.ThemeColor('list.errorForeground')),
  sync: new vscode.ThemeIcon('sync'),
};

function tooltipWithCommand(
  text: string,
  command: { commandId: string; label: string },
): vscode.MarkdownString {
  const markdown = new vscode.MarkdownString(undefined, false);
  markdown.isTrusted = { enabledCommands: [command.commandId] };
  markdown.appendText(text);
  markdown.appendMarkdown(`\n\n[${command.label}](command:${command.commandId})`);
  return markdown;
}

/**
 * Maps the pure tree model to VS Code tree items. Text is plain, except that a tooltip with
 * a `tooltipCommand` is a MarkdownString: its text is escaped, and only that one command
 * may run from it.
 */
export class PrTreeProvider implements vscode.TreeDataProvider<TreeNode>, vscode.Disposable {
  private readonly changed = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this.changed.event;
  private roots: TreeNode[] = [];
  private dotStyle: StatusDotStyle = 'dot';

  setRoots(roots: TreeNode[], dotStyle: StatusDotStyle): void {
    this.roots = roots;
    this.dotStyle = dotStyle;
    this.changed.fire();
  }

  getChildren(element?: TreeNode): TreeNode[] {
    return element ? (element.children ?? []) : this.roots;
  }

  getTreeItem(node: TreeNode): vscode.TreeItem {
    const collapsible =
      node.children && node.children.length > 0
        ? node.type === 'group'
          ? vscode.TreeItemCollapsibleState.Expanded
          : vscode.TreeItemCollapsibleState.Collapsed
        : vscode.TreeItemCollapsibleState.None;
    const item = new vscode.TreeItem(node.label, collapsible);
    item.id = node.id;
    item.contextValue = contextValueOf(node);
    if (node.description) {
      item.description = node.description;
    }
    if (node.tooltip) {
      item.tooltip =
        node.type === 'pr' && node.tooltipCommand
          ? tooltipWithCommand(node.tooltip, node.tooltipCommand)
          : node.tooltip;
    }

    switch (node.type) {
      case 'status':
        item.iconPath = STATUS_ICONS[node.icon];
        if (node.commandId) {
          item.command = { command: node.commandId, title: node.label };
        }
        break;
      case 'group':
        item.iconPath = new vscode.ThemeIcon(node.role === 'author' ? 'account' : 'eye');
        break;
      case 'pr':
        // A status dot replaces the PR icon (draft state stays in the tooltip); its meaning
        // is spelled out in the tooltip and the accessibility label.
        item.iconPath = node.status
          ? statusIcon(node.status, this.dotStyle)
          : new vscode.ThemeIcon(node.draft ? 'git-pull-request-draft' : 'git-pull-request');
        item.accessibilityInformation = { label: node.accessibilityLabel };
        item.command = {
          command: 'bitbucket-pr.markPrSeen',
          title: 'Mark as seen',
          arguments: [node],
        };
        break;
      case 'thread':
        // A paperclip marks an attached thread; "resolved" and "new" stay in the description.
        item.iconPath = node.attached
          ? new vscode.ThemeIcon('attach', new vscode.ThemeColor('charts.blue'))
          : node.resolved
            ? new vscode.ThemeIcon('check', new vscode.ThemeColor('disabledForeground'))
            : new vscode.ThemeIcon(
                'comment',
                node.unread ? new vscode.ThemeColor('charts.blue') : undefined,
              );
        item.command = {
          command: 'bitbucket-pr.markRead',
          title: 'Mark as read',
          arguments: [node],
        };
        break;
      case 'reply':
        item.iconPath = new vscode.ThemeIcon(
          'comment',
          node.unread ? new vscode.ThemeColor('charts.blue') : undefined,
        );
        item.command = {
          command: 'bitbucket-pr.markRead',
          title: 'Mark as read',
          arguments: [node],
        };
        break;
      case 'more':
        item.iconPath = new vscode.ThemeIcon('ellipsis');
        break;
    }
    return item;
  }

  dispose(): void {
    this.changed.dispose();
  }
}
