import { describe, expect, it } from 'vitest';
import { selectFolder } from '../../../src/session/newSessionFolder';

const REPO = { workspace: 'acme', slug: 'widgets' };
const remote = (name: string, workspace: string, slug: string) => ({
  name,
  repo: { workspace, slug },
});

describe('selectFolder', () => {
  it('uses the single folder whose remote is the PR repository (case-insensitive)', () => {
    expect(
      selectFolder(
        [
          { folder: '/w/a', remotes: [remote('origin', 'acme', 'other')] },
          { folder: '/w/b', remotes: [remote('origin', 'ACME', 'Widgets')] },
        ],
        REPO,
      ),
    ).toEqual({ kind: 'single', folder: '/w/b', remote: remote('origin', 'ACME', 'Widgets') });
  });

  it('prefers origin over another remote of the same folder', () => {
    const selection = selectFolder(
      [
        {
          folder: '/w/a',
          remotes: [remote('fork', 'acme', 'widgets'), remote('origin', 'acme', 'widgets')],
        },
      ],
      REPO,
    );
    expect(selection).toMatchObject({ kind: 'single', remote: { name: 'origin' } });
  });

  it('asks among the matching folders when several match', () => {
    expect(
      selectFolder(
        [
          { folder: '/w/a', remotes: [remote('origin', 'acme', 'widgets')] },
          { folder: '/w/b', remotes: [remote('upstream', 'acme', 'widgets')] },
          { folder: '/w/c', remotes: [] },
        ],
        REPO,
      ),
    ).toEqual({ kind: 'ask', reason: 'several', folders: ['/w/a', '/w/b'] });
  });

  it('asks among all folders when none match, and with no folders at all', () => {
    expect(
      selectFolder(
        [
          { folder: '/w/a', remotes: [] },
          { folder: '/w/b', remotes: [remote('origin', 'acme', 'other')] },
        ],
        REPO,
      ),
    ).toEqual({ kind: 'ask', reason: 'none', folders: ['/w/a', '/w/b'] });
    expect(selectFolder([], REPO)).toEqual({ kind: 'ask', reason: 'none', folders: [] });
  });
});
