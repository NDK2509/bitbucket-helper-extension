import * as vscode from 'vscode';
import { authorizationHeader } from '../api/auth';
import type { CredentialSecret } from '../api/types';

const SECRET_KEY = 'bitbucketPr.credentials';

function isCredential(value: unknown): value is CredentialSecret {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const c = value as Record<string, unknown>;
  if (typeof c.token !== 'string' || c.token.length === 0) {
    return false;
  }
  return c.kind === 'bearer' || (c.kind === 'basic' && typeof c.email === 'string');
}

/** The only place credentials are persisted: VS Code SecretStorage. */
export class CredentialStore implements vscode.Disposable {
  private readonly subscription: vscode.Disposable;
  private cached: CredentialSecret | undefined;
  private loaded = false;
  private readonly changed = new vscode.EventEmitter<void>();
  readonly onDidChange = this.changed.event;

  constructor(private readonly secrets: vscode.SecretStorage) {
    this.subscription = secrets.onDidChange((e) => {
      if (e.key === SECRET_KEY) {
        this.loaded = false;
        this.changed.fire();
      }
    });
  }

  async get(): Promise<CredentialSecret | undefined> {
    if (!this.loaded) {
      const raw = await this.secrets.get(SECRET_KEY);
      this.cached = undefined;
      if (raw) {
        try {
          const parsed: unknown = JSON.parse(raw);
          this.cached = isCredential(parsed) ? parsed : undefined;
        } catch {
          this.cached = undefined;
        }
      }
      this.loaded = true;
    }
    return this.cached;
  }

  async getAuthorization(): Promise<string | undefined> {
    const secret = await this.get();
    return secret ? authorizationHeader(secret) : undefined;
  }

  async save(secret: CredentialSecret): Promise<void> {
    await this.secrets.store(SECRET_KEY, JSON.stringify(secret));
    this.cached = secret;
    this.loaded = true;
  }

  async clear(): Promise<void> {
    await this.secrets.delete(SECRET_KEY);
    this.cached = undefined;
    this.loaded = true;
  }

  dispose(): void {
    this.subscription.dispose();
    this.changed.dispose();
  }
}
