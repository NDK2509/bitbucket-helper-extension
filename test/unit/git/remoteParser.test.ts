import { describe, expect, it } from 'vitest';
import { parseBitbucketRemote, parseRemoteConfig, remoteFor } from '../../../src/git/remoteParser';

describe('parseBitbucketRemote', () => {
  it.each([
    ['https://bitbucket.org/acme/widgets.git', 'acme', 'widgets'],
    ['https://bitbucket.org/acme/widgets', 'acme', 'widgets'],
    ['https://alice@bitbucket.org/acme/widgets.git', 'acme', 'widgets'],
    ['git@bitbucket.org:acme/widgets.git', 'acme', 'widgets'],
    ['ssh://git@bitbucket.org/acme/widgets.git', 'acme', 'widgets'],
    ['ssh://git@bitbucket.org:22/acme/my.repo.git', 'acme', 'my.repo'],
  ])('%s', (url, workspace, slug) => {
    expect(parseBitbucketRemote(url)).toEqual({ workspace, slug });
  });

  it.each([
    'https://github.com/acme/widgets.git',
    'git@github.com:acme/widgets.git',
    'https://bitbucket.org.evil.com/acme/widgets.git',
    'https://bitbucket.org/acme',
    'not a url',
    '',
  ])('rejects %s', (url) => {
    expect(parseBitbucketRemote(url)).toBeUndefined();
  });
});

describe('parseRemoteConfig', () => {
  it('keeps only Bitbucket remotes, with their names (also names containing dots)', () => {
    const output = [
      'remote.origin.url git@bitbucket.org:acme/widgets.git',
      'remote.gh.url https://github.com/acme/widgets.git',
      'remote.my.fork.url https://alice@bitbucket.org/alice/widgets.git',
      'garbage',
      '',
    ].join('\n');
    expect(parseRemoteConfig(output)).toEqual([
      { name: 'origin', repo: { workspace: 'acme', slug: 'widgets' } },
      { name: 'my.fork', repo: { workspace: 'alice', slug: 'widgets' } },
    ]);
    expect(parseRemoteConfig('')).toEqual([]);
  });
});

describe('remoteFor', () => {
  const remotes = [
    { name: 'fork', repo: { workspace: 'acme', slug: 'widgets' } },
    { name: 'origin', repo: { workspace: 'Acme', slug: 'Widgets' } },
    { name: 'other', repo: { workspace: 'acme', slug: 'gadgets' } },
  ];

  it('finds the remote of the repository case-insensitively, preferring origin', () => {
    expect(remoteFor(remotes, { workspace: 'acme', slug: 'widgets' })?.name).toBe('origin');
    expect(remoteFor(remotes, { workspace: 'acme', slug: 'gadgets' })?.name).toBe('other');
    expect(remoteFor(remotes, { workspace: 'acme', slug: 'nope' })).toBeUndefined();
  });
});
