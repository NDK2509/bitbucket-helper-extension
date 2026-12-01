import { describe, expect, it } from 'vitest';
import { summarizeActivity } from '../../../src/poll/summary';

const number = (key: string) => Number(key.split('#')[1]);
const activity = {
  newPrs: ['ws/r#15'],
  newComments: [
    { prKey: 'ws/r#12', commentId: 1 },
    { prKey: 'ws/r#12', commentId: 2 },
  ],
};

describe('summarizeActivity', () => {
  it('aggregates PRs and comments into one message', () => {
    expect(summarizeActivity(activity, 'all', number)).toEqual({
      message: 'Bitbucket: new PR #15, 2 new comments on PR #12',
      prKeys: ['ws/r#15', 'ws/r#12'],
    });
  });

  it('honours the notification mode', () => {
    expect(summarizeActivity(activity, 'prsOnly', number)?.message).toBe('Bitbucket: new PR #15');
    expect(summarizeActivity(activity, 'commentsOnly', number)?.message).toBe(
      'Bitbucket: 2 new comments on PR #12',
    );
    expect(summarizeActivity(activity, 'off', number)).toBeUndefined();
  });

  it('returns nothing when there is no activity', () => {
    expect(summarizeActivity({ newPrs: [], newComments: [] }, 'all', number)).toBeUndefined();
  });

  it('shortens long lists', () => {
    const many = { newPrs: ['a#1', 'a#2', 'a#3', 'a#4', 'a#5'], newComments: [] };
    expect(summarizeActivity(many, 'all', number)?.message).toBe(
      'Bitbucket: new PR #1, new PR #2, new PR #3 and 2 more',
    );
  });
});
