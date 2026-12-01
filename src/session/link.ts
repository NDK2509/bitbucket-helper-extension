import type { KeyValueStore } from '../state/types';
import { isSessionId, parseSessionMarker } from './marker';

export interface SessionLink {
  sessionId: string;
  cwd?: string;
  /** Single-line session title captured when a local session was picked (display only). */
  title?: string;
  linkedAt: string;
  source: 'manual' | 'description';
}

export const LINKS_KEY = 'bitbucketPr.sessionLinks';

/** Manual links, keyed by `workspace/repo#prId`, kept in their own storage key. */
export class LinkStore {
  constructor(private readonly storage: KeyValueStore) {}

  get(prKey: string): SessionLink | undefined {
    return this.all()[prKey];
  }

  /** Rejects anything that is not a session UUID: the id ends up in `claude --resume <id>`. */
  async set(prKey: string, link: Omit<SessionLink, 'source'>): Promise<void> {
    if (!isSessionId(link.sessionId)) {
      throw new Error('A session link needs a valid session UUID.');
    }
    await this.storage.update(LINKS_KEY, {
      ...this.all(),
      [prKey]: { ...link, source: 'manual' },
    });
  }

  async remove(prKey: string): Promise<void> {
    const links = this.all();
    delete links[prKey];
    await this.storage.update(LINKS_KEY, links);
  }

  private all(): Record<string, SessionLink> {
    const stored = this.storage.get<unknown>(LINKS_KEY);
    return typeof stored === 'object' && stored !== null && !Array.isArray(stored)
      ? { ...(stored as Record<string, SessionLink>) }
      : {};
  }
}

/**
 * Link resolution order: a manual link wins, then the `Claude-Session:` marker in the
 * PR description. Returns undefined when neither exists (caller falls back to
 * `claude --continue`). Description links are derived on every call, so editing or
 * removing the marker takes effect on the next poll.
 */
export function resolveSessionLink(
  manual: SessionLink | undefined,
  description: string,
  now: Date = new Date(),
): SessionLink | undefined {
  if (manual) {
    return manual;
  }
  const marker = parseSessionMarker(description);
  if (!marker) {
    return undefined;
  }
  return {
    sessionId: marker.sessionId,
    ...(marker.cwd ? { cwd: marker.cwd } : {}),
    linkedAt: now.toISOString(),
    source: 'description',
  };
}
