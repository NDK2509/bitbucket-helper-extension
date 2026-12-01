import { describe, expect, it } from 'vitest';
import { LinkStore, resolveSessionLink } from '../../../src/session/link';
import { isSessionId, parseSessionMarker } from '../../../src/session/marker';
import { FakeMemento } from '../helpers';

const ID = '123e4567-e89b-42d3-a456-426614174000';

describe('parseSessionMarker', () => {
  it('finds the marker on its own line', () => {
    expect(parseSessionMarker(`Fixes things.\n\nClaude-Session: ${ID}\nMore text`)).toEqual({
      sessionId: ID,
    });
  });

  it('normalizes case and reads Claude-Cwd when it is an absolute path', () => {
    expect(
      parseSessionMarker(`Claude-Session: ${ID.toUpperCase()}\nClaude-Cwd: /home/me/proj`),
    ).toEqual({ sessionId: ID, cwd: '/home/me/proj' });
    expect(parseSessionMarker(`Claude-Session: ${ID}\nClaude-Cwd: relative/dir`)).toEqual({
      sessionId: ID,
    });
  });

  it('rejects malformed or inline markers', () => {
    expect(parseSessionMarker('')).toBeUndefined();
    expect(parseSessionMarker('Claude-Session: not-a-uuid')).toBeUndefined();
    expect(parseSessionMarker(`see Claude-Session: ${ID} here`)).toBeUndefined();
    expect(parseSessionMarker(`Claude-Session: ${ID}; rm -rf /`)).toBeUndefined();
  });
});

describe('isSessionId', () => {
  it('accepts UUIDs only', () => {
    expect(isSessionId(ID)).toBe(true);
    expect(isSessionId(`${ID} `)).toBe(false);
    expect(isSessionId('abc')).toBe(false);
  });
});

describe('resolveSessionLink', () => {
  const manual = {
    sessionId: '00000000-0000-4000-8000-000000000001',
    cwd: '/x',
    linkedAt: 't',
    source: 'manual' as const,
  };

  it('prefers the manual link over the description marker', () => {
    expect(resolveSessionLink(manual, `Claude-Session: ${ID}`)).toBe(manual);
  });

  it('falls back to the marker, which disappears when the marker is removed', () => {
    expect(resolveSessionLink(undefined, `Claude-Session: ${ID}`)).toMatchObject({
      sessionId: ID,
      source: 'description',
    });
    expect(resolveSessionLink(undefined, 'edited, marker gone')).toBeUndefined();
  });
});

describe('LinkStore', () => {
  it('stores, reads and removes manual links per PR key', async () => {
    const store = new LinkStore(new FakeMemento());
    await store.set('ws/r#1', { sessionId: ID, cwd: '/x', linkedAt: 't' });
    await store.set('ws/r#2', { sessionId: ID, linkedAt: 't' });
    expect(store.get('ws/r#1')).toMatchObject({ sessionId: ID, source: 'manual' });
    await store.remove('ws/r#1');
    expect(store.get('ws/r#1')).toBeUndefined();
    expect(store.get('ws/r#2')).toBeDefined();
  });
});
