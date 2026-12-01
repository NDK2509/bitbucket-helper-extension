import { describe, expect, it } from 'vitest';
import { LinkStore, resolveSessionLink } from '../../../src/session/link';
import { FakeMemento } from '../helpers';

const ID = '123e4567-e89b-42d3-a456-426614174000';

describe('LinkStore', () => {
  it('stores a manual link with the session title and removes it again', async () => {
    const store = new LinkStore(new FakeMemento());
    await store.set('ws/repo#1', { sessionId: ID, cwd: '/work', title: 'Fix it', linkedAt: 't' });
    expect(store.get('ws/repo#1')).toEqual({
      sessionId: ID,
      cwd: '/work',
      title: 'Fix it',
      linkedAt: 't',
      source: 'manual',
    });
    await store.remove('ws/repo#1');
    expect(store.get('ws/repo#1')).toBeUndefined();
  });

  it('refuses anything that is not a UUID (it is passed to `claude --resume`)', async () => {
    const memento = new FakeMemento();
    const store = new LinkStore(memento);
    for (const bad of ['--dangerously-skip-permissions', '', 'abc', `${ID}; rm -rf /`, `${ID}\n`]) {
      await expect(store.set('ws/repo#1', { sessionId: bad, linkedAt: 't' })).rejects.toThrow();
    }
    expect(memento.data.size).toBe(0);
  });

  it('lets a manual link win over a description marker', () => {
    const manual = { sessionId: ID, linkedAt: 't', source: 'manual' as const };
    const description = 'Claude-Session: 00000000-0000-4000-8000-000000000000';
    expect(resolveSessionLink(manual, description)).toBe(manual);
    expect(resolveSessionLink(undefined, description)?.source).toBe('description');
  });
});
