export type ApiErrorKind =
  | 'auth' // 401: bad, revoked or expired credentials
  | 'forbidden' // 403: token lacks a scope or access
  | 'notFound' // 404: repository or PR not visible
  | 'rateLimited' // 429
  | 'server' // 5xx
  | 'network' // DNS, connection reset, offline
  | 'timeout'
  | 'aborted'
  | 'badResponse' // unexpected status, redirect, or malformed body
  | 'blockedUrl'; // URL outside the allowlist

/**
 * Error raised by the Bitbucket client. The message is safe to show or log:
 * it never contains credentials, headers, response bodies, comments or code.
 */
export class ApiError extends Error {
  constructor(
    readonly kind: ApiErrorKind,
    message: string,
    readonly status?: number,
    /** Milliseconds from a `Retry-After` header, when present. */
    readonly retryAfterMs?: number,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export function isApiError(error: unknown): error is ApiError {
  return error instanceof ApiError;
}
