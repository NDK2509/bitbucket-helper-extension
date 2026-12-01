import { describe, expect, it } from 'vitest';
import { parseBitbucketRemote } from '../../../src/git/remoteParser';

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
