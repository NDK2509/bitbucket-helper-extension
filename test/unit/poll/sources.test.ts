import { describe, expect, it } from 'vitest';
import {
  classifyFromList,
  mergeCandidates,
  repoSourceSpec,
  workspaceAuthoredSourceSpec,
} from '../../../src/poll/sources';
import type { Candidate } from '../../../src/poll/sources';
import { ALICE, ME, makePr } from '../helpers';

const REPO = { workspace: 'ws', slug: 'repo' };

describe('classifyFromList', () => {
  it('author wins regardless of the reviewers field', () => {
    expect(classifyFromList(makePr(1), ME)).toBe('author');
    expect(classifyFromList(makePr(1, { reviewers: [ME] }), ME)).toBe('author');
  });

  it('trusts a non-empty reviewers list in both directions', () => {
    expect(classifyFromList(makePr(1, { author: ALICE, reviewers: [ME] }), ME)).toBe('reviewer');
    expect(classifyFromList(makePr(1, { author: ALICE, reviewers: [ALICE] }), ME)).toBeUndefined();
  });

  it('does not read a missing or empty reviewers list as "no reviewers"', () => {
    expect(classifyFromList(makePr(1, { author: ALICE, reviewers: [] }), ME)).toBe('needsLookup');
    const omitted = makePr(1, { author: ALICE });
    delete omitted.reviewers;
    expect(classifyFromList(omitted, ME)).toBe('needsLookup');
  });
});

describe('classifyFromList user matching', () => {
  it('ignores brace and case differences in uuids', () => {
    const bare = { uuid: 'ABC-123', displayName: 'Me' };
    const braced = { uuid: '{abc-123}', displayName: 'Me' };
    expect(classifyFromList(makePr(1, { author: ALICE, reviewers: [braced] }), bare)).toBe(
      'reviewer',
    );
    expect(classifyFromList(makePr(1, { author: braced }), bare)).toBe('author');
  });

  it('falls back to account_id when the uuids differ', () => {
    const me = { uuid: '{me}', displayName: 'Me', accountId: '557058:abc' };
    const other = { uuid: '{other}', displayName: 'Me', accountId: '557058:abc' };
    expect(classifyFromList(makePr(1, { author: ALICE, reviewers: [other] }), me)).toBe('reviewer');
    const stranger = { uuid: '{x}', displayName: 'X', accountId: '1:other' };
    expect(
      classifyFromList(makePr(1, { author: ALICE, reviewers: [stranger] }), me),
    ).toBeUndefined();
  });
});

describe('source specs', () => {
  it('uses non-clashing baseline scopes', () => {
    expect(repoSourceSpec(REPO).scope).toBe('ws/repo');
    expect(workspaceAuthoredSourceSpec({ slug: 'My-WS', uuid: '{u}' }).scope).toBe(
      'workspace:my-ws',
    );
  });
});

describe('mergeCandidates', () => {
  const candidate = (over: Partial<Candidate> & Pick<Candidate, 'role' | 'scope'>): Candidate => ({
    repo: REPO,
    pr: makePr(1),
    ...over,
  });

  it('keeps one entry per PR and unions the scopes', () => {
    const merged = mergeCandidates([
      candidate({ role: 'author', scope: 'ws/repo' }),
      candidate({ role: 'author', scope: 'workspace:ws' }),
      candidate({ role: 'author', scope: 'workspace:ws' }),
      candidate({ role: 'author', scope: 'ws/other', pr: makePr(2), repo: REPO }),
    ]);
    expect(merged.map((m) => [m.key, m.scopes])).toEqual([
      ['ws/repo#1', ['ws/repo', 'workspace:ws']],
      ['ws/repo#2', ['ws/other']],
    ]);
  });

  it('applies the precedence author > reviewer > needsLookup in either order', () => {
    const roles = (order: Candidate['role'][]) =>
      mergeCandidates(order.map((role, i) => candidate({ role, scope: `s${i}` })))[0]?.role;
    expect(roles(['needsLookup', 'reviewer', 'author'])).toBe('author');
    expect(roles(['author', 'reviewer'])).toBe('author');
    expect(roles(['reviewer', 'needsLookup'])).toBe('reviewer');
    expect(roles(['needsLookup', 'reviewer'])).toBe('reviewer');
  });

  it('compares keys case-insensitively and keeps the first spelling', () => {
    const merged = mergeCandidates([
      candidate({ role: 'reviewer', scope: 'ws/repo', repo: { workspace: 'WS', slug: 'Repo' } }),
      candidate({ role: 'author', scope: 'workspace:ws' }),
    ]);
    expect(merged).toHaveLength(1);
    expect(merged[0]).toMatchObject({ key: 'WS/Repo#1', role: 'author' });
  });
});
