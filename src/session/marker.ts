const UUID_PATTERN = '[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}';
const UUID_RE = new RegExp(`^${UUID_PATTERN}$`);
const SESSION_LINE_RE = new RegExp(`^[ \\t]*Claude-Session:[ \\t]*(${UUID_PATTERN})[ \\t]*$`, 'm');
const CWD_LINE_RE = /^[ \t]*Claude-Cwd:[ \t]*(\S.*?)[ \t]*$/m;

export interface SessionMarker {
  sessionId: string;
  /** Untrusted hint from the PR description; only used when it is inside a workspace folder. */
  cwd?: string;
}

export function isSessionId(value: string): boolean {
  return UUID_RE.test(value);
}

export function normalizeSessionId(value: string): string {
  return value.trim().toLowerCase();
}

export function isPlausibleAbsolutePath(value: string): boolean {
  // eslint-disable-next-line no-control-regex
  if (value.length > 500 || /[\u0000-\u001f\u007f]/.test(value)) {
    return false;
  }
  return value.startsWith('/') || /^[A-Za-z]:[\\/]/.test(value);
}

/**
 * Parses `Claude-Session: <uuid>` (and optional `Claude-Cwd: <abs path>`) from a PR
 * description. Returns undefined when no well-formed marker is present.
 */
export function parseSessionMarker(description: string): SessionMarker | undefined {
  const session = SESSION_LINE_RE.exec(description);
  if (!session?.[1]) {
    return undefined;
  }
  const marker: SessionMarker = { sessionId: normalizeSessionId(session[1]) };
  const cwd = CWD_LINE_RE.exec(description)?.[1];
  if (cwd && isPlausibleAbsolutePath(cwd)) {
    marker.cwd = cwd;
  }
  return marker;
}
