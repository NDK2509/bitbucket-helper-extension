import { describe, expect, it } from 'vitest';
import { redactSecrets } from '../../../src/util/redact';
import { oneLine, sanitizeText } from '../../../src/util/text';
import { isBitbucketWebUrl, pullRequestWebUrl } from '../../../src/util/url';

describe('redactSecrets', () => {
  it('removes Authorization-style values and known secrets', () => {
    const text = 'Authorization: Basic YWJjOmRlZg== and Bearer abcdef123456 plus tok-123456';
    const out = redactSecrets(text, ['tok-123456']);
    expect(out).not.toContain('YWJjOmRlZg==');
    expect(out).not.toContain('abcdef123456');
    expect(out).not.toContain('tok-123456');
  });
});

describe('text helpers', () => {
  it('sanitizeText strips control characters but keeps newlines', () => {
    const esc = String.fromCharCode(27);
    expect(sanitizeText(`a${esc}[31mb\r\nc\td`)).toBe('a[31mb\nc    d');
  });

  it('oneLine collapses whitespace and truncates', () => {
    expect(oneLine('a\n\n  b   c', 100)).toBe('a b c');
    expect(oneLine('abcdef', 3)).toBe('abc...');
  });
});

describe('url helpers', () => {
  it('only opens https://bitbucket.org links', () => {
    expect(isBitbucketWebUrl('https://bitbucket.org/ws/repo/pull-requests/1')).toBe(true);
    for (const bad of [
      undefined,
      '',
      'http://bitbucket.org/x',
      'https://evil.com/bitbucket.org',
      'https://bitbucket.org.evil.com/x',
      'javascript:alert(1)',
      'file:///etc/passwd',
    ]) {
      expect(isBitbucketWebUrl(bad)).toBe(false);
    }
  });

  it('builds a PR URL', () => {
    expect(pullRequestWebUrl('ws', 'repo', 3)).toBe(
      'https://bitbucket.org/ws/repo/pull-requests/3',
    );
  });
});
