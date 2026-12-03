import { describe, expect, it } from 'vitest';
import { LinkStore } from '../../../src/session/link';
import { isSessionId } from '../../../src/session/marker';
import {
  generateSessionId,
  newSessionLink,
  newSessionTitle,
} from '../../../src/session/newSession';
import { newSessionSeedMode } from '../../../src/session/newSessionTarget';
import { FakeMemento } from '../helpers';

const ID = '123E4567-E89B-42D3-A456-426614174000';

describe('generateSessionId', () => {
  it('returns a lower-case UUID that passes the link validation, fresh each time', () => {
    const first = generateSessionId();
    const second = generateSessionId();
    expect(isSessionId(first)).toBe(true);
    expect(first).toBe(first.toLowerCase());
    expect(second).not.toBe(first);
  });

  it('normalizes an injected generator and rejects anything that is not a UUID', () => {
    expect(generateSessionId(() => ID)).toBe(ID.toLowerCase());
    expect(() => generateSessionId(() => 'x; rm -rf /')).toThrow(/valid session UUID/);
    expect(() => generateSessionId(() => '')).toThrow();
  });
});

describe('new session link', () => {
  it('titles the session after the PR and builds a link the store accepts', async () => {
    expect(newSessionTitle(42)).toBe('New session for PR #42');
    const link = newSessionLink(
      ID,
      '/work/app',
      newSessionTitle(42),
      new Date('2026-12-03T10:00:00Z'),
    );
    expect(link).toEqual({
      sessionId: ID.toLowerCase(),
      cwd: '/work/app',
      title: 'New session for PR #42',
      linkedAt: '2026-12-03T10:00:00.000Z',
    });

    const store = new LinkStore(new FakeMemento());
    await store.set('ws/repo#42', link);
    expect(store.get('ws/repo#42')).toEqual({ ...link, source: 'manual' });
  });

  it('replaces an existing link only through an explicit set (last write wins)', async () => {
    const store = new LinkStore(new FakeMemento());
    const other = '99999999-9999-4999-8999-999999999999';
    await store.set('ws/repo#42', newSessionLink(other, '/old', 'Old'));
    await store.set('ws/repo#42', newSessionLink(ID, '/work/app', newSessionTitle(42)));
    expect(store.get('ws/repo#42')?.sessionId).toBe(ID.toLowerCase());
  });
});

describe('newSessionSeedMode', () => {
  it('never submits (argument) and never drops the PR context (none)', () => {
    expect(newSessionSeedMode('terminalText')).toBe('terminalText');
    expect(newSessionSeedMode('argument')).toBe('terminalText');
    expect(newSessionSeedMode('clipboard')).toBe('clipboard');
    expect(newSessionSeedMode('none')).toBe('clipboard');
  });
});
