import { describe, expect, it } from 'vitest';
import { collectKnownPeople } from '../../../src/api/people';

describe('collectKnownPeople', () => {
  const ann = { uuid: '{ann}', displayName: 'Ann Lee', nickname: 'ann.lee' };
  const bo = { uuid: '{bo}', displayName: 'Bo' };

  it('lists each person once, sorted by display name, with the identifier to store', () => {
    expect(collectKnownPeople([bo, ann, { ...bo }])).toEqual([
      { displayName: 'Ann Lee', nickname: 'ann.lee', identifier: 'ann.lee' },
      { displayName: 'Bo', identifier: 'Bo' },
    ]);
  });

  it('merges a nickname seen in another payload and treats uuid forms as equal', () => {
    const bare = { uuid: 'ANN', displayName: 'Ann Lee' };
    expect(collectKnownPeople([bare, ann])).toEqual([
      { displayName: 'Ann Lee', nickname: 'ann.lee', identifier: 'ann.lee' },
    ]);
  });

  it('leaves out me and nameless entries', () => {
    expect(
      collectKnownPeople([ann, bo, { uuid: '{x}', displayName: '  ' }], { uuid: '{ANN}' }),
    ).toEqual([{ displayName: 'Bo', identifier: 'Bo' }]);
  });
});
