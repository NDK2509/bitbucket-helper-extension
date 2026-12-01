import { describe, expect, it } from 'vitest';
import { matchesIdentifier } from '../../../src/api/identity';
import type { MergeRule } from '../../../src/api/mergeRule';
import { mergeReadiness, myReviewState } from '../../../src/api/review';
import type { Participant } from '../../../src/api/types';
import { ALICE, ME } from '../helpers';

const person = (uuid: string, extra: object = {}) => ({ uuid, displayName: `P ${uuid}`, ...extra });
const part = (
  user: ReturnType<typeof person>,
  approved: boolean,
  changes = false,
  isReviewer = true,
): Participant => ({ user, approved, changesRequested: changes, isReviewer });
const RIKAI = person('{r1}', {
  displayName: 'Rikai Thoan',
  nickname: 'Rikai.Thoan',
  accountId: '70:abc',
});
const BOB = person('{bob}');
const CAROL = person('{carol}');
const RULE: MergeRule = { minApprovals: 2, requiredApprovers: ['Rikai.Thoan'], anyOf: [] };

describe('myReviewState', () => {
  it('is unknown without a usable participants list', () => {
    expect(myReviewState({}, ME)).toBeUndefined();
    expect(myReviewState({ participants: [] }, ME)).toBeUndefined();
  });

  it('maps approved, changes requested and "no entry yet" to pending', () => {
    expect(myReviewState({ participants: [part(ME, true)] }, ME)).toBe('approved');
    expect(myReviewState({ participants: [part(ME, false, true)] }, ME)).toBe('changesRequested');
    expect(myReviewState({ participants: [part(ME, false)] }, ME)).toBe('pending');
    expect(myReviewState({ participants: [part(ALICE, true)] }, ME)).toBe('pending');
  });

  it('matches me despite uuid form differences', () => {
    const shouting = { uuid: ME.uuid.toUpperCase().slice(1, -1), displayName: 'x' };
    expect(myReviewState({ participants: [part(shouting, true)] }, ME)).toBe('approved');
  });
});

describe('myReviewState: who counts as approved', () => {
  it('counts an approver who was never added as a reviewer (role PARTICIPANT, approved=true)', () => {
    const asParticipant = part(ME, true, false, false);
    expect(myReviewState({ participants: [asParticipant, part(ALICE, false)] }, ME)).toBe(
      'approved',
    );
  });

  it('counts state "approved" the mapper turned into approved=true, matched by account id alone', () => {
    const sameAccount = { uuid: '{other-form}', displayName: 'Me', accountId: '70:me' };
    const me = { uuid: '{me}', displayName: 'Me Myself', accountId: '70:me' };
    expect(myReviewState({ participants: [part(sameAccount, true)] }, me)).toBe('approved');
  });
});

describe('matchesIdentifier', () => {
  it('matches nickname, display name, account id and uuid case-insensitively', () => {
    for (const id of ['rikai thoan', 'RIKAI.THOAN', '70:ABC', '{R1}', 'r1']) {
      expect(matchesIdentifier(RIKAI, id)).toBe(true);
    }
    expect(matchesIdentifier(RIKAI, 'Rikai')).toBe(false);
    expect(matchesIdentifier(RIKAI, '  ')).toBe(false);
    expect(matchesIdentifier(BOB, 'Rikai.Thoan')).toBe(false);
  });
});

describe('mergeReadiness', () => {
  const pr = (participants: Participant[]) => ({ participants, author: ME });

  it('is ready with every required approver and enough approvals in total', () => {
    expect(mergeReadiness(pr([part(RIKAI, true), part(BOB, true)]), ME, RULE)).toEqual({
      ready: true,
      missingRequired: [],
      requiredApproved: ['Rikai.Thoan'],
      anyOfApproved: [],
      missingAnyOf: [],
      approvals: 2,
      approvalsNeeded: 2,
      moreApprovalsNeeded: 0,
      approverIds: ['bob', 'r1'],
      changesRequestedBy: [],
      unmatched: [],
    });
  });

  it('counts the required approver towards the total (minApprovals is a total)', () => {
    const rikaiOnly = mergeReadiness(pr([part(RIKAI, true)]), ME, RULE);
    expect(rikaiOnly).toMatchObject({ ready: false, approvals: 1, moreApprovalsNeeded: 1 });
    const one = { ...RULE, minApprovals: 1 };
    expect(mergeReadiness(pr([part(RIKAI, true)]), ME, one)?.ready).toBe(true);
  });

  it('is not ready without the required approver, however many others approved', () => {
    expect(mergeReadiness(pr([part(BOB, true), part(CAROL, true)]), ME, RULE)).toMatchObject({
      ready: false,
      missingRequired: ['Rikai.Thoan'],
      approvals: 2,
      moreApprovalsNeeded: 0, // Rikai alone completes it
    });
    expect(mergeReadiness(pr([part(RIKAI, false, true), part(BOB, true)]), ME, RULE)).toMatchObject(
      { ready: false, missingRequired: ['Rikai.Thoan'] },
    );
  });

  it('reports what is still missing: the person and the extra approvals', () => {
    expect(mergeReadiness(pr([part(RIKAI, false)]), ME, RULE)).toMatchObject({
      missingRequired: ['Rikai.Thoan'],
      moreApprovalsNeeded: 1,
    });
    const three = { ...RULE, minApprovals: 3 };
    expect(mergeReadiness(pr([part(BOB, true)]), ME, three)).toMatchObject({
      missingRequired: ['Rikai.Thoan'],
      moreApprovalsNeeded: 1,
    });
  });

  it('is blocked by anyone requesting changes, and names them', () => {
    const result = mergeReadiness(
      pr([part(RIKAI, true), part(BOB, true), part(CAROL, false, true)]),
      ME,
      RULE,
    );
    expect(result).toMatchObject({ ready: false, changesRequestedBy: ['P {carol}'] });
    expect(result?.approvals).toBe(2); // changes requested is not an approval
  });

  it('does not count me or the author as approvers', () => {
    const result = mergeReadiness(
      { participants: [part(RIKAI, true), part(ME, true), part(ALICE, true)], author: ALICE },
      ME,
      RULE,
    );
    expect(result).toMatchObject({ ready: false, approvals: 1 });
  });

  it('raises the total to the number of named people', () => {
    const two = { minApprovals: 1, requiredApprovers: ['Rikai.Thoan', 'P {bob}'], anyOf: [] };
    expect(mergeReadiness(pr([part(RIKAI, true), part(BOB, true)]), ME, two)?.ready).toBe(true);
    expect(mergeReadiness(pr([part(RIKAI, true)]), ME, two)).toMatchObject({
      ready: false,
      approvalsNeeded: 2,
      missingRequired: ['P {bob}'],
    });
  });

  it('needs one of the anyOf people when given, counted in the total', () => {
    const rule: MergeRule = {
      minApprovals: 2,
      requiredApprovers: ['Rikai.Thoan'],
      anyOf: ['P {bob}', 'P {carol}'],
    };
    expect(mergeReadiness(pr([part(RIKAI, true), part(ALICE, true)]), ME, rule)).toMatchObject({
      ready: false,
      missingAnyOf: ['P {bob}', 'P {carol}'],
      moreApprovalsNeeded: 0,
    });
    expect(mergeReadiness(pr([part(RIKAI, true), part(CAROL, true)]), ME, rule)).toMatchObject({
      ready: true,
      anyOfApproved: ['P {carol}'],
      missingAnyOf: [],
    });
    expect(mergeReadiness(pr([part(CAROL, true)]), ME, rule)).toMatchObject({
      ready: false,
      missingRequired: ['Rikai.Thoan'],
      moreApprovalsNeeded: 0,
    });
  });

  it('names configured people who match nobody on the PR', () => {
    expect(mergeReadiness(pr([part(BOB, true)]), ME, RULE)?.unmatched).toEqual(['Rikai.Thoan']);
    expect(mergeReadiness(pr([part(RIKAI, false), part(BOB, true)]), ME, RULE)?.unmatched).toEqual(
      [],
    );
  });

  it('skips a required approver who is not a reviewer when requiredOnlyWhenReviewer is on', () => {
    const participants = [part(RIKAI, false, false, false), part(BOB, true)];
    const rule = { ...RULE, minApprovals: 1 };
    expect(mergeReadiness(pr(participants), ME, rule, true)?.ready).toBe(true);
    expect(mergeReadiness(pr(participants), ME, rule, false)?.ready).toBe(false);
    // Rikai is a reviewer here, so still required.
    expect(mergeReadiness(pr([part(RIKAI, false), part(BOB, true)]), ME, rule, true)?.ready).toBe(
      false,
    );
  });

  it('works without required approvers (a count only) and is off when nothing is asked', () => {
    const others = { minApprovals: 1, requiredApprovers: [], anyOf: [] };
    expect(mergeReadiness(pr([part(BOB, true)]), ME, others)?.ready).toBe(true);
    const nothing = { minApprovals: 0, requiredApprovers: [], anyOf: [] };
    expect(mergeReadiness(pr([part(BOB, true)]), ME, nothing)).toBeUndefined();
  });

  it('is unknown when participants are missing or empty', () => {
    expect(mergeReadiness({ author: ME }, ME, RULE)).toBeUndefined();
    expect(mergeReadiness(pr([]), ME, RULE)).toBeUndefined();
  });
});
