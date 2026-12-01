import * as vscode from 'vscode';
import type { RepoRef } from '../api/types';
import { parseRepoRef, parseRepositories } from '../config/parse';
import type { Controller } from '../controller';
import { suggestRepositoriesFromWorkspace } from '../git/suggestRepos';

const DISMISSED_KEY = 'bitbucketPr.remoteSuggestionDismissed';

function configTarget(): vscode.ConfigurationTarget {
  return vscode.workspace.workspaceFolders?.length
    ? vscode.ConfigurationTarget.Workspace
    : vscode.ConfigurationTarget.Global;
}

async function addToSettings(repo: RepoRef): Promise<void> {
  const config = vscode.workspace.getConfiguration('bitbucketPr');
  const target = configTarget();
  const inspected = config.inspect<string[]>('repositories');
  const current =
    (target === vscode.ConfigurationTarget.Workspace
      ? inspected?.workspaceValue
      : inspected?.globalValue) ?? [];
  const next = parseRepositories([...current, `${repo.workspace}/${repo.slug}`]).repos.map(
    (r) => `${r.workspace}/${r.slug}`,
  );
  await config.update('repositories', next, target);
}

/** Command: pick a repository from this workspace's git remotes, or type one. */
export async function addRepository(): Promise<void> {
  const configured = new Set(
    parseRepositories(
      vscode.workspace.getConfiguration('bitbucketPr').get('repositories'),
    ).repos.map((r) => `${r.workspace}/${r.slug}`.toLowerCase()),
  );
  const suggestions = (await suggestRepositoriesFromWorkspace()).filter(
    (r) => !configured.has(`${r.workspace}/${r.slug}`.toLowerCase()),
  );

  const manual = {
    label: '$(edit) Enter workspace/repository...',
    repo: undefined as RepoRef | undefined,
  };
  const picked = await vscode.window.showQuickPick(
    [
      ...suggestions.map((repo) => ({
        label: `${repo.workspace}/${repo.slug}`,
        description: 'from git remote',
        repo: repo as RepoRef | undefined,
      })),
      manual,
    ],
    { placeHolder: 'Repository to watch' },
  );
  if (!picked) {
    return;
  }
  let repo = picked.repo;
  if (!repo) {
    const typed = await vscode.window.showInputBox({
      prompt: 'Bitbucket Cloud repository as workspace/repo_slug',
      validateInput: (value) => (parseRepoRef(value) ? undefined : 'Expected workspace/repo_slug'),
    });
    repo = typed ? parseRepoRef(typed) : undefined;
  }
  if (repo) {
    await addToSettings(repo);
  }
}

/**
 * On startup, when nothing is configured and the workspace has a Bitbucket remote, offer
 * to watch it. Asks for confirmation and remembers "don't ask again" per workspace.
 */
export async function suggestFromRemoteOnce(
  context: vscode.ExtensionContext,
  controller: Controller,
): Promise<void> {
  const settings = controller.currentSettings();
  // In mode `auto` the explicit list is ignored, so suggesting an entry would do nothing.
  if (
    !controller.isSignedIn ||
    settings.repositories.length > 0 ||
    settings.discovery.mode === 'auto'
  ) {
    return;
  }
  if (context.workspaceState.get<boolean>(DISMISSED_KEY)) {
    return;
  }
  const [first] = await suggestRepositoriesFromWorkspace();
  if (!first) {
    return;
  }
  const name = `${first.workspace}/${first.slug}`;
  const choice = await vscode.window.showInformationMessage(
    `Watch ${name} for pull requests and comments?`,
    'Watch',
    'Not now',
    "Don't ask again",
  );
  if (choice === 'Watch') {
    await addToSettings(first);
  } else if (choice === "Don't ask again") {
    await context.workspaceState.update(DISMISSED_KEY, true);
  }
}
