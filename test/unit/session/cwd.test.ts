import { describe, expect, it } from 'vitest';
import { chooseCwd, sameDirectory } from '../../../src/session/cwd';
import type { SessionLink } from '../../../src/session/link';

const link = (source: SessionLink['source'], cwd?: string): SessionLink => ({
  sessionId: '123e4567-e89b-42d3-a456-426614174000',
  linkedAt: 't',
  source,
  ...(cwd ? { cwd } : {}),
});

describe('chooseCwd', () => {
  const folders = ['/work/app', '/work/lib'];

  it('uses a manual link’s directory as chosen by the user', () => {
    expect(chooseCwd(link('manual', '/elsewhere/proj'), folders)).toBe('/elsewhere/proj');
  });

  it('uses a description directory only inside a workspace folder', () => {
    expect(chooseCwd(link('description', '/work/lib/pkg'), folders)).toBe('/work/lib/pkg');
    expect(chooseCwd(link('description', '/work/app'), folders)).toBe('/work/app');
  });

  it('ignores description directories outside the workspace (including traversal)', () => {
    expect(chooseCwd(link('description', '/etc'), folders)).toBe('/work/app');
    expect(chooseCwd(link('description', '/work/app/../../etc'), folders)).toBe('/work/app');
    expect(chooseCwd(link('description', '/work/app-evil'), folders)).toBe('/work/app');
  });

  it('falls back to the first workspace folder, or undefined without one', () => {
    expect(chooseCwd(undefined, folders)).toBe('/work/app');
    expect(chooseCwd(link('manual'), [])).toBeUndefined();
  });
});

describe('sameDirectory', () => {
  it('ignores trailing separators and dot segments, but not prefixes or parents', () => {
    expect(sameDirectory('/work/app', '/work/app/', 'linux')).toBe(true);
    expect(sameDirectory('/work/app', '/work/./app', 'linux')).toBe(true);
    expect(sameDirectory('/work/app', '/work/app2', 'linux')).toBe(false);
    expect(sameDirectory('/work/app', '/work', 'linux')).toBe(false);
  });

  it('is case-sensitive on Linux and case-insensitive on Windows', () => {
    expect(sameDirectory('/work/App', '/work/app', 'linux')).toBe(false);
    expect(sameDirectory('/Work/App', '/work/app', 'win32')).toBe(true);
  });
});
