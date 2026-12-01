export interface HttpRequest {
  url: string;
  headers: Record<string, string>;
  signal: AbortSignal;
}

export interface HttpResponse {
  status: number;
  headers: { get(name: string): string | null };
  text(): Promise<string>;
}

/** Minimal transport so tests can mock Bitbucket without any network. */
export type HttpTransport = (request: HttpRequest) => Promise<HttpResponse>;

/**
 * Default transport on top of the global `fetch`. Redirects are never followed
 * automatically so the Authorization header cannot be forwarded to another host.
 */
export const fetchTransport: HttpTransport = (request) =>
  fetch(request.url, {
    method: 'GET',
    headers: request.headers,
    redirect: 'manual',
    signal: request.signal,
  });
