import type { SessionLink } from './link';

export type SeedMode = 'terminalText' | 'argument' | 'clipboard' | 'none';

/** Bracketed paste markers: a multi-line paste is inserted as text, never submitted. */
export const PASTE_START = '\u001b[200~';
export const PASTE_END = '\u001b[201~';

export interface LaunchPlan {
  /** Executable launched directly (no shell). */
  command: string;
  args: string[];
  cwd: string | undefined;
  /** Typed into the terminal after startup, without Enter. */
  terminalInput?: string;
  /** Copied to the clipboard. */
  clipboardText?: string;
}

export interface LaunchPlanInput {
  command: string;
  /** Undefined means "continue the most recent session in cwd". */
  link: SessionLink | undefined;
  cwd: string | undefined;
  seedMode: SeedMode;
  /** Already sanitized prompt text, or undefined when there is nothing to seed. */
  promptText: string | undefined;
}

/**
 * Describes how to start Claude Code. The command and arguments are separate values for
 * a direct process launch, so comment text is never part of a shell command line. No
 * permission-bypass flags are ever added.
 */
export function buildLaunchPlan(input: LaunchPlanInput): LaunchPlan {
  const args = input.link ? ['--resume', input.link.sessionId] : ['--continue'];
  const plan: LaunchPlan = { command: input.command, args, cwd: input.cwd };
  const text = input.promptText;
  if (!text) {
    return plan;
  }
  switch (input.seedMode) {
    case 'argument':
      plan.args = [...args, text];
      break;
    case 'terminalText':
      plan.terminalInput = `${PASTE_START}${text}${PASTE_END}`;
      break;
    case 'clipboard':
      plan.clipboardText = text;
      break;
    case 'none':
      break;
  }
  return plan;
}
