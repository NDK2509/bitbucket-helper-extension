import { randomUUID } from 'node:crypto';
import type { SessionLink } from './link';
import { isSessionId, normalizeSessionId } from './marker';

/**
 * A fresh, random session id for `claude --session-id`. The generator is injectable for
 * tests; whatever it returns must be a UUID, because the id ends up on a command line.
 */
export function generateSessionId(random: () => string = randomUUID): string {
  const id = random();
  if (!isSessionId(id)) {
    throw new Error('Could not generate a valid session UUID.');
  }
  return normalizeSessionId(id);
}

/** Placeholder title of a session started from a PR (the real title only exists once Claude names it). */
export function newSessionTitle(prId: number): string {
  return `New session for PR #${prId}`;
}

/** The link stored for a session this extension started (or found) for a PR. */
export function newSessionLink(
  sessionId: string,
  cwd: string,
  title: string,
  now: Date = new Date(),
): Omit<SessionLink, 'source'> {
  return { sessionId: normalizeSessionId(sessionId), cwd, title, linkedAt: now.toISOString() };
}
