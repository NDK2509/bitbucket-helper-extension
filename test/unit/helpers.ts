import type { HttpRequest, HttpResponse, HttpTransport } from '../../src/api/http';
import type { BitbucketUser, PullRequest, PullRequestComment } from '../../src/api/types';
import type { KeyValueStore } from '../../src/state/types';
import type { Logger } from '../../src/util/logger';

export const ME: BitbucketUser = { uuid: '{me}', displayName: 'Me Myself' };
export const ALICE: BitbucketUser = { uuid: '{alice}', displayName: 'Alice' };

export class FakeMemento implements KeyValueStore {
  readonly data = new Map<string, unknown>();
  get<T>(key: string): T | undefined {
    const value = this.data.get(key);
    return value === undefined ? undefined : (structuredClone(value) as T);
  }
  async update(key: string, value: unknown): Promise<void> {
    this.data.set(key, structuredClone(value));
  }
}

export const testLogger: Logger & { lines: string[] } = {
  lines: [],
  info(m) {
    this.lines.push(`INFO ${m}`);
  },
  warn(m) {
    this.lines.push(`WARN ${m}`);
  },
  error(m) {
    this.lines.push(`ERROR ${m}`);
  },
};

export function makePr(id: number, overrides: Partial<PullRequest> = {}): PullRequest {
  return {
    id,
    title: `PR ${id}`,
    description: '',
    state: 'OPEN',
    draft: false,
    author: ME,
    reviewers: [],
    sourceBranch: `feature/${id}`,
    destinationBranch: 'main',
    commentCount: 0,
    taskCount: 0,
    createdOn: '2026-11-01T00:00:00Z',
    updatedOn: '2026-11-01T00:00:00Z',
    htmlUrl: `https://bitbucket.org/ws/repo/pull-requests/${id}`,
    ...overrides,
  };
}

export function makeComment(
  id: number,
  overrides: Partial<PullRequestComment> = {},
): PullRequestComment {
  return {
    id,
    createdOn: `2026-11-02T00:00:${String(id % 60).padStart(2, '0')}Z`,
    updatedOn: '2026-11-02T00:00:00Z',
    text: `comment ${id}`,
    author: ALICE,
    resolved: false,
    ...overrides,
  };
}

export interface MockReply {
  status?: number;
  body?: unknown;
  headers?: Record<string, string>;
  /** Throw instead of answering. */
  fail?: Error;
}

/** Transport that answers from a url -> reply map (or function) and records requests. */
export function mockTransport(
  replies: Record<string, MockReply> | ((req: HttpRequest) => MockReply),
): { transport: HttpTransport; requests: HttpRequest[] } {
  const requests: HttpRequest[] = [];
  const transport: HttpTransport = async (req) => {
    requests.push(req);
    const reply = typeof replies === 'function' ? replies(req) : replies[req.url];
    if (!reply) {
      throw new Error(`Unmocked URL: ${req.url}`);
    }
    if (reply.fail) {
      throw reply.fail;
    }
    const headers = new Map(
      Object.entries(reply.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v] as const),
    );
    const response: HttpResponse = {
      status: reply.status ?? 200,
      headers: { get: (name) => headers.get(name.toLowerCase()) ?? null },
      text: async () => JSON.stringify(reply.body ?? {}),
    };
    return response;
  };
  return { transport, requests };
}
