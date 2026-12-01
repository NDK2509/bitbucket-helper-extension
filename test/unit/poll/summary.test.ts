import { describe, expect, it } from 'vitest';
import {
  mergeReadyMessage,
  mergeReadyNotificationsOn,
  summarizeActivity,
} from '../../../src/poll/summary';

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

describe('merge-ready notification', () => {
  it('names the PR and its title for one pull request', () => {
    expect(mergeReadyMessage([{ id: 12, title: 'Fix the login bug' }])).toBe(
      'PR #12 Fix the login bug is ready to merge',
    );
  });

  it('shortens a long title and strips control characters', () => {
    const message = mergeReadyMessage([{ id: 1, title: `${'x'.repeat(200)}\u001b[31m` }]);
    expect(message).toBe(`PR #1 ${'x'.repeat(80)}... is ready to merge`);
    expect(mergeReadyMessage([{ id: 2, title: 'a\nb\u202ec' }])).toBe(
      'PR #2 a bc is ready to merge',
    );
  });

  it('is one line for several pull requests', () => {
    const prs = [1, 2, 3, 4, 5].map((id) => ({ id, title: `t${id}` }));
    expect(mergeReadyMessage(prs.slice(0, 2))).toBe('2 PRs are ready to merge: #1, #2');
    expect(mergeReadyMessage(prs)).toBe('5 PRs are ready to merge: #1, #2, #3 and 2 more');
    expect(mergeReadyMessage([])).toBeUndefined();
  });

  it('follows the notify setting and the existing notification mode', () => {
    expect(mergeReadyNotificationsOn('all', true)).toBe(true);
    expect(mergeReadyNotificationsOn('prsOnly', true)).toBe(true);
    expect(mergeReadyNotificationsOn('commentsOnly', true)).toBe(false);
    expect(mergeReadyNotificationsOn('off', true)).toBe(false);
    expect(mergeReadyNotificationsOn('all', false)).toBe(false);
  });
});
