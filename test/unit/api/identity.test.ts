import { describe, expect, it } from 'vitest';
import { isSameUser, normalizeUuid } from '../../../src/api/identity';

describe('normalizeUuid', () => {
  it('strips braces, whitespace and case', () => {
    expect(normalizeUuid(' {AbC-1} ')).toBe('abc-1');
    expect(normalizeUuid('abc-1')).toBe('abc-1');
  });
});

describe('isSameUser', () => {
  it('matches equal uuids across brace and case differences', () => {
    expect(isSameUser({ uuid: '{ABC}' }, { uuid: 'abc' })).toBe(true);
    expect(isSameUser({ uuid: '{abc}' }, { uuid: '{abd}' })).toBe(false);
  });

  it('matches on account id only when both sides have a non-empty one', () => {
    expect(isSameUser({ uuid: '{a}', accountId: '1:x' }, { uuid: '{b}', accountId: '1:x' })).toBe(
      true,
    );
    expect(isSameUser({ uuid: '{a}' }, { uuid: '{b}', accountId: '1:x' })).toBe(false);
    expect(isSameUser({ uuid: '{a}', accountId: '' }, { uuid: '{b}', accountId: '' })).toBe(false);
  });
});
