import { describe, expect, it } from 'vitest';
import type { MergeRule } from '../../../src/api/mergeRule';
import type { MergeReadiness } from '../../../src/api/review';
import { prStatus, prStatusLines, prStatusReasons } from '../../../src/views/prStatus';
import type { PrStatusInput } from '../../../src/views/prStatus';

const base: PrStatusInput = { role: 'author', draft: false, unreadComments: 0, unseen: false };
const RULE: MergeRule = { minApprovals: 2, requiredApprovers: ['Rikai.Thoan'], anyOf: [] };
const ready: MergeReadiness = {
  ready: true,
  missingRequired: [],
  requiredApproved: ['Rikai.Thoan'],
  anyOfApproved: [],
  missingAnyOf: [],
  approvals: 2,
  approvalsNeeded: 2,
  moreApprovalsNeeded: 0,
  approverIds: ['bob', 'rikai'],
  changesRequestedBy: [],
  unmatched: [],
};
const notReady: MergeReadiness = {
  ...ready,
  ready: false,
  missingRequired: ['Rikai.Thoan'],
  requiredApproved: [],
  approvals: 0,
  moreApprovalsNeeded: 1,
  approverIds: [],
};
const mergeable: PrStatusInput = { ...base, mergeReadiness: ready, conflict: 'clean' };

describe('prStatus: PRs I authored', () => {
  it('is red for unread comments from co-workers, whatever else is true', () => {
    expect(prStatus({ ...base, unreadComments: 2 })).toBe('red');
    expect(prStatus({ ...mergeable, unreadComments: 1 })).toBe('red');
    expect(prStatus({ ...base, unreadComments: 1, conflict: 'conflicts', unseen: true })).toBe(
      'red',
    );
  });

  it('is yellow for a merge conflict, also when the PR would be merge-ready', () => {
    expect(prStatus({ ...base, conflict: 'conflicts' })).toBe('yellow');
    expect(prStatus({ ...mergeable, conflict: 'conflicts' })).toBe('yellow');
  });

  it('is yellow for an unseen PR (the first poll baselines own PRs, so this is rare)', () => {
    expect(prStatus({ ...base, unseen: true })).toBe('yellow');
    expect(prStatus({ ...mergeable, unseen: true })).toBe('yellow');
  });

  it('is green only when merge-ready with a known clean conflict state', () => {
    expect(prStatus(mergeable)).toBe('green');
    expect(prStatus({ ...mergeable, conflict: undefined })).toBeUndefined(); // unknown is not clean
    expect(prStatus({ ...base, mergeReadiness: notReady, conflict: 'clean' })).toBeUndefined();
    expect(prStatus({ ...mergeable, mergeReadiness: undefined })).toBeUndefined(); // approvals unknown
  });

  it('never shows green for a draft', () => {
    expect(prStatus({ ...mergeable, draft: true })).toBeUndefined();
  });

  it('has no dot when nothing applies, and the review state is ignored for authored PRs', () => {
    expect(prStatus(base)).toBeUndefined();
    expect(prStatus({ ...base, review: 'approved' })).toBeUndefined();
    expect(prStatus({ ...base, review: 'pending' })).toBeUndefined();
  });
});

describe('prStatus: PRs I review and approved (always green)', () => {
  const approved: PrStatusInput = { ...base, role: 'reviewer', review: 'approved' };

  it('is green whatever is unread, and says how many unread comments were not counted', () => {
    const input = { ...approved, unreadComments: 2 };
    expect(prStatus(input)).toBe('green');
    expect(prStatusLines(input)).toEqual([
      'Green dot - you approved; 2 unread comments not counted',
    ]);
    expect(prStatusReasons(input)).toEqual(['you approved; 2 unread comments not counted']);
    expect(prStatusLines({ ...approved, unreadComments: 1 })[0]).toBe(
      'Green dot - you approved; 1 unread comment not counted',
    );
  });

  it('is green for an unseen PR too', () => {
    expect(prStatus({ ...approved, unseen: true, unreadComments: 1 })).toBe('green');
    expect(prStatusLines({ ...approved, unseen: true })).toEqual([
      'Green dot - you approved this PR',
    ]);
  });

  it('keeps the plain wording when nothing is unread', () => {
    expect(prStatusLines(approved)).toEqual(['Green dot - you approved this PR']);
  });

  it('is red with unread comments when I asked for changes, and without a dot when nothing is new', () => {
    const changes: PrStatusInput = { ...base, role: 'reviewer', review: 'changesRequested' };
    expect(prStatus({ ...changes, unreadComments: 1 })).toBe('red');
    expect(prStatus(changes)).toBeUndefined();
  });

  it('never goes green from an unknown review state, and says what would change it', () => {
    const input: PrStatusInput = { ...base, role: 'reviewer', unreadComments: 1 };
    expect(prStatus(input)).toBe('red');
    expect(prStatusLines(input)).toContain(
      'Review status not loaded yet (if you approved, the dot turns green once it loads)',
    );
    expect(prStatus({ ...base, role: 'reviewer' })).toBeUndefined();
  });

  it('does not apply to PRs I authored: unread co-worker comments stay red', () => {
    expect(prStatus({ ...base, review: 'approved', unreadComments: 1 })).toBe('red');
  });
});

describe('prStatus: PRs I review', () => {
  const mine: PrStatusInput = { ...base, role: 'reviewer' };

  it('is green when I approved and nothing is new', () => {
    expect(prStatus({ ...mine, review: 'approved' })).toBe('green');
  });

  it('is yellow when I have not reviewed yet, or the PR is unseen', () => {
    expect(prStatus({ ...mine, review: 'pending' })).toBe('yellow');
    expect(prStatus({ ...mine, review: 'pending', unseen: true })).toBe('yellow');
    expect(prStatus({ ...mine, review: 'approved', unseen: true })).toBe('green'); // approval wins
  });

  it('is red with unread comments unless I approved', () => {
    expect(prStatus({ ...mine, review: 'approved', unreadComments: 1 })).toBe('green');
    expect(prStatus({ ...mine, review: 'pending', unreadComments: 1 })).toBe('red');
  });

  it('shows nothing once I requested changes, or while my state is unknown', () => {
    expect(prStatus({ ...mine, review: 'changesRequested' })).toBeUndefined();
    expect(prStatus(mine)).toBeUndefined();
  });

  it('ignores the merge-ready rule and conflicts (those are for my own PRs)', () => {
    expect(prStatus({ ...mine, mergeReadiness: ready, conflict: 'clean' })).toBeUndefined();
    expect(prStatus({ ...mine, conflict: 'conflicts' })).toBeUndefined();
  });
});

describe('prStatusLines', () => {
  it('starts with "<Colour> dot - <reason>" so colour is not the only signal', () => {
    expect(prStatusLines({ ...base, unreadComments: 2 })[0]).toBe('Red dot - 2 unread comments');
    expect(prStatusLines({ ...base, unreadComments: 1 })[0]).toBe('Red dot - 1 unread comment');
    expect(prStatusLines({ ...base, unseen: true })[0]).toBe('Yellow dot - new pull request');
    expect(prStatusLines({ ...base, conflict: 'conflicts' })[0]).toBe(
      'Yellow dot - merge conflict',
    );
    expect(prStatusLines({ ...base, role: 'reviewer', review: 'pending' })[0]).toBe(
      'Yellow dot - awaiting your review',
    );
    expect(prStatusLines({ ...base, role: 'reviewer', review: 'approved' })[0]).toBe(
      'Green dot - you approved this PR',
    );
  });

  it('says the PR is ready to merge, by whom, and that it only looks at approvals and conflicts', () => {
    expect(prStatusLines(mergeable)).toEqual([
      'Green dot - ready to merge: approved by Rikai.Thoan and 1 other',
      'Based on approvals and conflicts only',
    ]);
  });

  it('lists the suppressed reasons as "Also"', () => {
    expect(prStatusLines({ ...mergeable, unreadComments: 3, conflict: 'conflicts' })).toEqual([
      'Red dot - 3 unread comments',
      'Also: merge conflict',
      'approved by Rikai.Thoan and 1 other, but the merge conflict blocks merging',
    ]);
  });

  it('says that a conflict blocks a merge-ready PR instead of claiming it is ready', () => {
    const lines = prStatusLines({ ...mergeable, conflict: 'conflicts' });
    expect(lines).toEqual([
      'Yellow dot - merge conflict',
      'approved by Rikai.Thoan and 1 other, but the merge conflict blocks merging',
    ]);
    expect(lines.join(' ')).not.toContain('ready to merge');
  });

  it('states the rule in words, then what is still missing, without a dot', () => {
    expect(
      prStatusLines({ ...base, mergeRule: RULE, mergeReadiness: notReady, conflict: 'clean' }),
    ).toEqual(['Rule: 2 approvals incl. Rikai.Thoan', 'Waiting for: Rikai.Thoan, 1 more approval']);
    expect(
      prStatusLines({
        ...base,
        mergeRule: RULE,
        mergeReadiness: { ...ready, ready: false, changesRequestedBy: ['Carol', 'Dan'] },
        conflict: 'clean',
      }),
    ).toEqual(['Rule: 2 approvals incl. Rikai.Thoan', 'Changes requested by Carol, Dan']);
  });

  it('shows the rule on a ready PR too, above the basis footer', () => {
    expect(prStatusLines({ ...mergeable, mergeRule: RULE })).toEqual([
      'Green dot - ready to merge: approved by Rikai.Thoan and 1 other',
      'Rule: 2 approvals incl. Rikai.Thoan',
      'Based on approvals and conflicts only',
    ]);
  });

  it('names an "any of" wait and a required person nobody on the PR matches', () => {
    const rule: MergeRule = { ...RULE, anyOf: ['Ann', 'Bo'] };
    const waiting: MergeReadiness = {
      ...notReady,
      missingAnyOf: ['Ann', 'Bo'],
      moreApprovalsNeeded: 0,
      unmatched: ['Rikai.Thoan', 'Zed'],
    };
    expect(
      prStatusLines({ ...base, mergeRule: rule, mergeReadiness: waiting, conflict: 'clean' }),
    ).toEqual([
      'Rule: 2 approvals incl. Rikai.Thoan and one of Ann, Bo',
      'Waiting for: Rikai.Thoan, one of Ann, Bo',
      'No participant matches: Rikai.Thoan (not added yet, or spelt differently)',
    ]);
  });

  it('says when merge data is not loaded yet instead of claiming anything', () => {
    expect(prStatusLines({ ...base, mergeRule: RULE })).toEqual([
      'Rule: 2 approvals incl. Rikai.Thoan',
      'Merge status not loaded yet',
    ]);
    expect(prStatusLines(base)).toEqual([]); // rule off for this PR
    expect(prStatusLines({ ...base, mergeReadiness: ready })).toEqual([
      'Conflict status not loaded yet',
    ]);
    expect(prStatusLines({ ...base, role: 'reviewer' })).toEqual(['Review status not loaded yet']);
  });

  it('states changes requested and drafts when there is no dot', () => {
    expect(prStatusLines({ ...base, role: 'reviewer', review: 'changesRequested' })).toEqual([
      'You requested changes',
    ]);
    expect(prStatusLines({ ...mergeable, draft: true })).toEqual([
      'Draft: not shown as ready to merge',
    ]);
  });

  it('lists several reasons, strongest first, and nothing when nothing applies', () => {
    expect(prStatusLines({ ...base, unreadComments: 1, conflict: 'conflicts' })).toEqual([
      'Red dot - 1 unread comment',
      'Also: merge conflict',
    ]);
    expect(prStatusLines(base)).toEqual([]);
  });
});

describe('prStatusReasons', () => {
  it('gives short reasons without colour words for screen readers', () => {
    expect(prStatusReasons({ ...base, unreadComments: 2, conflict: 'conflicts' })).toEqual([
      '2 unread comments',
      'merge conflict',
    ]);
  });
});
