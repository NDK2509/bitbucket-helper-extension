import { describe, expect, it } from 'vitest';
import {
  clampIntervalSeconds,
  discoveryEnabled,
  explicitRepositories,
  exceedsRequestBudget,
  parseDiscoveryMode,
  parseNotificationMode,
  parseRepoRef,
  parseExistingTabDelivery,
  parseOpenInMode,
  parseRefreshMinutes,
  parseRepositories,
  parseRoles,
  parseSeedMode,
  parseStatusDotStyle,
  parseWorkspaceSlugs,
} from '../../../src/config/parse';

describe('settings parsing', () => {
  it('parses workspace/repo and rejects junk', () => {
    expect(parseRepoRef('my-ws/my.repo_1')).toEqual({ workspace: 'my-ws', slug: 'my.repo_1' });
    for (const bad of ['', 'one', 'a/b/c', '../x', 'a/ b', '/repo', 'ws/']) {
      expect(parseRepoRef(bad)).toBeUndefined();
    }
  });

  it('de-duplicates case-insensitively and reports invalid entries', () => {
    expect(parseRepositories(['A/b', 'a/B', 'x/y', 'bad', 7])).toEqual({
      repos: [
        { workspace: 'A', slug: 'b' },
        { workspace: 'x', slug: 'y' },
      ],
      invalid: ['bad', '7'],
    });
    expect(parseRepositories(undefined).repos).toEqual([]);
  });

  it('clamps the poll interval to 30 s and flags it', () => {
    expect(clampIntervalSeconds(10)).toEqual({ seconds: 30, clamped: true });
    expect(clampIntervalSeconds(120)).toEqual({ seconds: 120, clamped: false });
    expect(clampIntervalSeconds('x')).toEqual({ seconds: 120, clamped: false });
  });

  it('warns when the request budget would exceed 60% of the baseline', () => {
    expect(exceedsRequestBudget(5, 120)).toBe(false); // 150/h
    expect(exceedsRequestBudget(10, 30)).toBe(true); // 1200/h
    expect(exceedsRequestBudget(10, 120)).toBe(false); // 300/h
  });

  it('applies safe defaults for enums', () => {
    expect(parseRoles(['x'])).toEqual(['author', 'reviewer']);
    expect(parseRoles(['reviewer', 'reviewer'])).toEqual(['reviewer']);
    expect(parseNotificationMode('weird')).toBe('all');
    expect(parseNotificationMode('off')).toBe('off');
    expect(parseSeedMode('weird')).toBe('terminalText');
    expect(parseSeedMode('argument')).toBe('argument');
    expect(parseOpenInMode(undefined)).toBe('auto');
    expect(parseOpenInMode('weird')).toBe('auto');
    expect(parseOpenInMode('extension')).toBe('extension');
    expect(parseOpenInMode('terminal')).toBe('terminal');
    expect(parseExistingTabDelivery(undefined)).toBe('mention');
    expect(parseExistingTabDelivery('weird')).toBe('mention');
    expect(parseExistingTabDelivery('paste')).toBe('paste');
    expect(parseExistingTabDelivery('clipboard')).toBe('clipboard');
  });
});

describe('discovery settings parsing', () => {
  it('defaults to both and accepts the three modes', () => {
    expect(parseDiscoveryMode(undefined)).toBe('both');
    expect(parseDiscoveryMode('weird')).toBe('both');
    expect(parseDiscoveryMode('explicit')).toBe('explicit');
    expect(parseDiscoveryMode('auto')).toBe('auto');
    expect(parseDiscoveryMode('both')).toBe('both');
  });

  it('only auto ignores the explicit list, only explicit disables discovery', () => {
    const repos = [{ workspace: 'a', slug: 'b' }];
    expect(explicitRepositories('explicit', repos)).toEqual(repos);
    expect(explicitRepositories('both', repos)).toEqual(repos);
    expect(explicitRepositories('auto', repos)).toEqual([]);
    expect(discoveryEnabled('explicit')).toBe(false);
    expect(discoveryEnabled('auto')).toBe(true);
    expect(discoveryEnabled('both')).toBe(true);
  });

  it('cleans workspace slug lists', () => {
    expect(parseWorkspaceSlugs([' a ', 'A', 'b', '', 3, null])).toEqual(['a', 'b']);
    expect(parseWorkspaceSlugs('nope')).toEqual([]);
    expect(parseWorkspaceSlugs(undefined)).toEqual([]);
  });
});

describe('status dot settings', () => {
  it('accepts the shape style and falls back to dot', () => {
    expect(parseStatusDotStyle('shape')).toBe('shape');
    for (const other of ['dot', 'x', undefined, 3]) {
      expect(parseStatusDotStyle(other)).toBe('dot');
    }
  });

  it('floors refresh minutes at 2 and falls back on junk', () => {
    expect(parseRefreshMinutes(10, 10)).toBe(10);
    expect(parseRefreshMinutes(0, 10)).toBe(2);
    expect(parseRefreshMinutes(7.9, 10)).toBe(7);
    expect(parseRefreshMinutes('5', 10)).toBe(10);
    expect(parseRefreshMinutes(undefined, 10)).toBe(10);
  });
});
