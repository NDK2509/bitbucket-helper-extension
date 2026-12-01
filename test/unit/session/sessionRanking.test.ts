import { describe, expect, it } from 'vitest';
import type { SessionSummary } from '../../../src/session/sessionIndex';
import { buildPickerEntries } from '../../../src/session/sessionPickerModel';
import { formatRelativeTime, rankSessions, shortenPath } from '../../../src/session/sessionRanking';

const NOW = Date.UTC(2026, 10, 30, 12, 0, 0);
const hoursAgo = (h: number): number => NOW - h * 3_600_000;

function session(id: string, over: Partial<SessionSummary> = {}): SessionSummary {
  return { id, title: `title ${id}`, modifiedAt: hoursAgo(1), ...over };
}

const context = { sourceBranch: 'feature/x', workspaceFolders: ['/work/app'] };

describe('rankSessions', () => {
  it('puts branch matches first, then workspace sessions, then the rest, newest first in each group', () => {
    const ranked = rankSessions(
      [
        session('other-new', { cwd: '/elsewhere', modifiedAt: hoursAgo(1) }),
        session('ws-old', { cwd: '/work/app/pkg', modifiedAt: hoursAgo(50) }),
        session('branch-old', {
          cwd: '/elsewhere',
          gitBranch: 'feature/x',
          modifiedAt: hoursAgo(90),
        }),
        session('ws-new', { cwd: '/work/app', modifiedAt: hoursAgo(2) }),
        session('branch-new', {
          cwd: '/work/app',
          gitBranch: 'feature/x',
          modifiedAt: hoursAgo(5),
        }),
        session('other-old', { modifiedAt: hoursAgo(80) }),
      ],
      context,
    );
    expect(ranked.map((r) => r.session.id)).toEqual([
      'branch-new',
      'branch-old',
      'ws-new',
      'ws-old',
      'other-new',
      'other-old',
    ]);
    expect(ranked.filter((r) => r.branchMatch)).toHaveLength(2);
  });

  it('does not match a different branch, a prefix sibling folder, or detached HEAD', () => {
    const ranked = rankSessions(
      [
        session('wrong-branch', { gitBranch: 'feature/y' }),
        session('prefix-folder', { cwd: '/work/app-evil' }),
        session('detached', { gitBranch: undefined }),
      ],
      context,
    );
    expect(ranked.every((r) => !r.branchMatch && !r.inWorkspace)).toBe(true);
  });

  it('matches a session that started on the PR branch', () => {
    const [r] = rankSessions(
      [session('a', { gitBranch: 'main', startBranch: 'feature/x' })],
      context,
    );
    expect(r?.branchMatch).toBe(true);
  });

  it('never matches an empty source branch', () => {
    const [r] = rankSessions([session('a', { gitBranch: '' })], { ...context, sourceBranch: '' });
    expect(r?.branchMatch).toBe(false);
  });

  it('works without workspace folders', () => {
    const [r] = rankSessions([session('a', { cwd: '/work/app' })], { workspaceFolders: [] });
    expect(r?.inWorkspace).toBe(false);
  });
});

describe('formatRelativeTime', () => {
  it('formats ages', () => {
    expect(formatRelativeTime(NOW - 5_000, NOW)).toBe('just now');
    expect(formatRelativeTime(NOW + 5_000, NOW)).toBe('just now');
    expect(formatRelativeTime(NOW - 5 * 60_000, NOW)).toBe('5 min ago');
    expect(formatRelativeTime(hoursAgo(3), NOW)).toBe('3 h ago');
    expect(formatRelativeTime(hoursAgo(49), NOW)).toBe('2 d ago');
    expect(formatRelativeTime(hoursAgo(24 * 65), NOW)).toBe('2 mo ago');
    expect(formatRelativeTime(hoursAgo(24 * 800), NOW)).toBe('2 y ago');
  });
});

describe('shortenPath', () => {
  it('abbreviates the home directory only at a path boundary', () => {
    expect(shortenPath('/home/me/Projects/app', '/home/me')).toBe('~/Projects/app');
    expect(shortenPath('/home/me', '/home/me')).toBe('~');
    expect(shortenPath('/home/mentor/app', '/home/me')).toBe('/home/mentor/app');
    expect(shortenPath('/srv/app', '/home/me')).toBe('/srv/app');
    expect(shortenPath('/srv/app', '')).toBe('/srv/app');
  });
});

describe('buildPickerEntries', () => {
  const ranked = rankSessions(
    [
      session('b', { cwd: '/home/me/app', gitBranch: 'feature/x', title: 'On the branch' }),
      session('w', { cwd: '/work/app', gitBranch: 'main', title: 'In the workspace' }),
      session('o', { cwd: '/elsewhere', title: 'Costs $(trash) money' }),
    ],
    context,
  );
  const options = { onlyWorkspace: false, nowMs: NOW, homeDir: '/home/me' };

  it('groups rows and fills label, description and detail', () => {
    const entries = buildPickerEntries(ranked, options);
    expect(entries.map((e) => (e.kind === 'separator' ? `-- ${e.label}` : e.label))).toEqual([
      '-- Matches the PR branch',
      'On the branch',
      '-- In this workspace',
      'In the workspace',
      '-- Other sessions',
      'Costs \\$(trash) money',
    ]);
    expect(entries[1]).toMatchObject({
      description: 'branch match · feature/x · 1 h ago',
      detail: '~/app',
    });
    expect(entries[3]).toMatchObject({ description: 'main · 1 h ago', detail: '/work/app' });
    expect(entries[5]).toMatchObject({ description: 'no branch · 1 h ago' });
  });

  it('filters to the workspace and branch matches only on request', () => {
    const entries = buildPickerEntries(ranked, { ...options, onlyWorkspace: true });
    const labels = entries.flatMap((e) => (e.kind === 'session' ? [e.label] : []));
    expect(labels).toEqual(['On the branch', 'In the workspace']);
    expect(entries.some((e) => e.kind === 'separator' && e.label === 'Other sessions')).toBe(false);
  });

  it('returns no rows for no sessions', () => {
    expect(buildPickerEntries([], options)).toEqual([]);
  });
});
