import type { BitbucketUser } from './types';

/**
 * Bitbucket writes UUIDs with braces (`{...}`) and may differ in case or brace use
 * between endpoints; compare them normalised.
 */
export function normalizeUuid(value: string): string {
  return value.trim().replace(/^\{/, '').replace(/\}$/, '').toLowerCase();
}

/**
 * True when both refer to the same Bitbucket account: equal normalised UUIDs, or equal
 * Atlassian `account_id`s when both sides carry one (the fallback when a payload's
 * UUID differs in form or is absent).
 */
export function isSameUser(
  a: Pick<BitbucketUser, 'uuid' | 'accountId'>,
  b: Pick<BitbucketUser, 'uuid' | 'accountId'>,
): boolean {
  if (normalizeUuid(a.uuid) === normalizeUuid(b.uuid)) {
    return true;
  }
  return a.accountId !== undefined && a.accountId !== '' && a.accountId === b.accountId;
}
