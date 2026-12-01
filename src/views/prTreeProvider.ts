import * as vscode from 'vscode';
import type { TreeNode } from './treeModel';

const STATUS_ICONS: Record<Extract<TreeNode, { type: 'status' }>['icon'], vscode.ThemeIcon> = {
  info: new vscode.ThemeIcon('info'),
  warning: new vscode.ThemeIcon('warning', new vscode.ThemeColor('list.warningForeground')),
  error: new vscode.ThemeIcon('error', new vscode.ThemeColor('list.errorForeground')),
  sync: new vscode.ThemeIcon('sync'),
};

/** Maps the pure tree model to VS Code tree items. All text is plain (no Markdown trust). */
export class PrTreeProvider implements vscode.TreeDataProvider<TreeNode>, vscode.Disposable {
  private readonly changed = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this.changed.event;
  private roots: TreeNode[] = [];

  setRoots(roots: TreeNode[]): void {
    this.roots = roots;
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
    if (node.description) {
      item.description = node.description;
    }
    if (node.tooltip) {
      item.tooltip = node.tooltip;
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
        item.contextValue = 'group';
        break;
      case 'pr':
        item.iconPath = new vscode.ThemeIcon(
          node.draft ? 'git-pull-request-draft' : 'git-pull-request',
          node.unread ? new vscode.ThemeColor('charts.blue') : undefined,
        );
        item.contextValue = node.linked ? 'prLinked' : 'pr';
        item.command = {
          command: 'bitbucket-pr.markPrSeen',
          title: 'Mark as seen',
          arguments: [node],
        };
        break;
      case 'thread':
        item.iconPath = node.resolved
          ? new vscode.ThemeIcon('check', new vscode.ThemeColor('disabledForeground'))
          : new vscode.ThemeIcon(
              'comment',
              node.unread ? new vscode.ThemeColor('charts.blue') : undefined,
            );
        item.contextValue = 'thread';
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
        item.contextValue = 'reply';
        item.command = {
          command: 'bitbucket-pr.markRead',
          title: 'Mark as read',
          arguments: [node],
        };
        break;
      case 'more':
        item.iconPath = new vscode.ThemeIcon('ellipsis');
        item.contextValue = 'more';
        break;
    }
    return item;
  }

  dispose(): void {
    this.changed.dispose();
  }
}
