import { isSameUser } from './identity';
import type { BitbucketUser } from './types';

/** Someone seen on a tracked pull request, offered when choosing who must approve. */
export interface KnownPerson {
  displayName: string;
  nickname?: string;
  /** What to write into the settings: the nickname when there is one, else the display name. */
  identifier: string;
}

/**
 * Distinct people (same uuid or account id counts once), sorted by display name, without
 * `exclude` (the signed-in user, who cannot approve their own PR).
 */
export function collectKnownPeople(
  users: readonly BitbucketUser[],
  exclude?: Pick<BitbucketUser, 'uuid' | 'accountId'>,
): KnownPerson[] {
  const distinct: BitbucketUser[] = [];
  for (const user of users) {
    if (user.displayName.trim() === '' || (exclude && isSameUser(user, exclude))) {
      continue;
    }
    const seen = distinct.findIndex((d) => isSameUser(d, user));
    const known = distinct[seen];
    if (!known) {
      distinct.push(user);
    } else if (!known.nickname && user.nickname) {
      distinct[seen] = { ...known, nickname: user.nickname }; // the same person, a richer payload
    }
  }
  return distinct
    .map((u) => ({
      displayName: u.displayName,
      ...(u.nickname ? { nickname: u.nickname } : {}),
      identifier: u.nickname || u.displayName,
    }))
    .sort((a, b) => a.displayName.localeCompare(b.displayName));
}
