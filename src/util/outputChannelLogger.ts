import * as vscode from 'vscode';
import type { Logger } from './logger';
import { redactSecrets } from './redact';

/** Logger backed by the "Bitbucket PR" output channel. Lines are timestamped and redacted. */
export class OutputChannelLogger implements Logger, vscode.Disposable {
  private readonly channel = vscode.window.createOutputChannel('Bitbucket PR');

  info(message: string): void {
    this.write('INFO', message);
  }

  warn(message: string): void {
    this.write('WARN', message);
  }

  error(message: string): void {
    this.write('ERROR', message);
  }

  show(): void {
    this.channel.show(true);
  }

  dispose(): void {
    this.channel.dispose();
  }

  private write(level: string, message: string): void {
    this.channel.appendLine(`${new Date().toISOString()} ${level} ${redactSecrets(message)}`);
  }
}
