import * as vscode from 'vscode';
import { isApiError } from '../api/errors';
import type { CredentialSecret } from '../api/types';
import type { Controller } from '../controller';

const SCOPES = 'read:user:bitbucket and read:pullrequest:bitbucket';
const DISCOVERY_SCOPE = 'read:workspace:bitbucket';

export async function signIn(controller: Controller): Promise<void> {
  const email = await vscode.window.showInputBox({
    title: 'Bitbucket sign-in (1/2)',
    prompt: 'Atlassian account email. Leave empty to send the token as a Bearer token instead.',
    placeHolder: 'you@example.com',
    ignoreFocusOut: true,
  });
  if (email === undefined) {
    return;
  }
  const token = await vscode.window.showInputBox({
    title: 'Bitbucket sign-in (2/2)',
    prompt: `Atlassian API token with the read-only scopes ${SCOPES} (add ${DISCOVERY_SCOPE} to find your pull requests in every workspace). It is stored in VS Code SecretStorage only.`,
    password: true,
    ignoreFocusOut: true,
    validateInput: (value) => (value.trim() ? undefined : 'Enter the API token'),
  });
  if (token === undefined) {
    return;
  }

  const secret: CredentialSecret = email.trim()
    ? { kind: 'basic', email: email.trim(), token: token.trim() }
    : { kind: 'bearer', token: token.trim() };

  try {
    const user = await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: 'Checking Bitbucket credentials' },
      () => controller.validate(secret),
    );
    await controller.completeSignIn(secret, user);
    void vscode.window.showInformationMessage(`Bitbucket: signed in as ${user.displayName}.`);
  } catch (error) {
    void vscode.window.showErrorMessage(signInFailureMessage(error));
  }
}

function signInFailureMessage(error: unknown): string {
  if (!isApiError(error)) {
    return 'Bitbucket sign-in failed. See the Bitbucket PR log.';
  }
  switch (error.kind) {
    case 'auth':
      return 'Bitbucket rejected the credentials. Check the email and token (or leave the email empty for Bearer), and that the token has not expired.';
    case 'forbidden':
      return `Bitbucket accepted the token but denied access. Make sure it has the scopes ${SCOPES}.`;
    case 'network':
    case 'timeout':
      return 'Could not reach Bitbucket. Check your connection and try again.';
    default:
      return `Bitbucket sign-in failed: ${error.message}`;
  }
}

export async function signOut(controller: Controller): Promise<void> {
  await controller.signOut();
  void vscode.window.showInformationMessage('Bitbucket: signed out. Unread state was kept.');
}
