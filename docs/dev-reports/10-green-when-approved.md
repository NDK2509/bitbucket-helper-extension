# 10 - Green when I approved

Request: "When I have reviewed and approved, turn it to green please" (screenshot: Reviewing group, #254 red, #260 red,
#261 yellow; #260 has my read comment and an unread comment from RIKAI.Thoan; I approved #260 on Bitbucket).
Design note: `docs/design/green-when-approved.md`.

> SUPERSEDED in part: the approval-time split described below was replaced by "approved always green"; see the final
> section "Update: approved always green". The root-cause analysis still holds.

## Root cause for #260 (proven from code vs. hypotheses)

Proven from code: `reasonsFor` in `src/views/prStatus.ts` pushes a red reason for any `unreadComments > 0` before it looks at
`review`, and the first reason decides the dot (red > yellow > green). `treeModel.buildPrNode` counted every comment that
the state store flags unread, with no relation to my review. RIKAI.Thoan's comment is unread (blue in the screenshot), so
#260 was red even if the approval was detected correctly. This fully explains the screenshot without any second problem.

Hypothesis checked, not the cause here (verified from code, not from the live API):

- Approval detection: `myReviewState` matches my participant entry with `isSameUser` (normalised uuid, or account id) and
  returns `approved` for `approved === true` or `state === 'approved'` (mapper). It ignores `role`, so an approver who is
  only a PARTICIPANT counts (new test). Nickname is irrelevant for me; it is only used for the merge-rule names.
- The lookup runs: a reviewer PR from a list payload has no `participants`, so `resolveRoles` calls `getPullRequest` (cap
  25 per poll; cached per `updated_on`; refreshed every `statusDots.reviewRefreshMinutes`, on manual refresh, reveal and
  focus via `expireStatus`). Test "looks up my approval ... finds it approved with its time".
- A failed or missing lookup is not silent: the PR stays listed with `review` undefined, never green, and the tooltip
  has `Review status not loaded yet`. New: when the dot is red in that state the line says
  `Review status not loaded yet (your approval, if any, cannot be taken into account)`.
- NOT changed, flagged: a PR I approved but where I am neither listed as `reviewers` nor the author is not shown at all
  (role classification only knows author/reviewer). Participant status counts for the dot, but such a PR never reaches the
  Reviewing group. If you want approved-participant PRs listed, that is a role-classification change; say so.
- Cannot be proven without your live data: whether #260's RIKAI comment was written before or after your approval. The
  new rule gives green if before, red if after; the tooltip shows which.

## Decisions

1. Approval time = `participants[].participated_on` of my entry. The swagger (fetched today) says: "For approvers, this is
   the time of their approval." So the primary source is Bitbucket's own time. The mapper previously dropped it; now
   `Participant.participatedOn` is kept (null/absent => undefined).
2. Fallback (no `participated_on`): `PrState.approvedObservedAt`, persisted, set the first poll that sees me approved,
   cleared once my state is known and not approved, kept while unknown. Source is shown in the tooltip ("Approval time not
   given by Bitbucket: comments counted from when it was first seen"). Consequence on upgrade: existing approved PRs
   without a Bitbucket time start counting from the first poll after the update.
3. Unread comments by others created at or before the approval time are "earlier": ignored for red, listed in the green
   tooltip. After it: red ("N new comments after your approval"). Unparseable comment time (or approval time): counted
   (never hides activity). Comparison is by instant (`Date.parse`), so offsets and microseconds are fine.
4. My own comments never count: the state store already marks own comments read (uuid match); the PR #260 end-to-end
   test asserts it.
5. Authored PRs: NO split, red stays for any unread co-worker comment. The author must respond to co-workers; approving
   one's own PR has no meaning; `review` is only computed for the reviewer role and the split is applied to reviewers only
   (test).
6. Unchanged: changes requested => no dot of its own (unread comments still red, no split); unknown review => never green;
   unseen PR => yellow beats green; the comment node still shows "new", unread badges/notifications unchanged (only the
   dot ignores earlier comments). Known limit: if Bitbucket moves `participated_on` on a later action of mine, comments
   between the two are ignored too.
7. Caveat of the rule you asked for: green on an approved PR no longer means "you have read everything"; the green
   tooltip states how many unread earlier comments were ignored so it is not hidden.

## Tooltips (exact)

- `Green dot - you approved; 1 earlier unread comment ignored` (or `you approved this PR` when none)
- `Red dot - 1 new comment after your approval` + `Also: you approved; ...`
- Fallback adds `Approval time not given by Bitbucket: comments counted from when it was first seen`

## Files

Source: `src/api/types.ts`, `src/api/mappers.ts`, `src/api/review.ts` (`ApprovalTime`, `myApprovalTime`,
`splitUnreadByApproval`), `src/state/types.ts`, `src/state/stateStore.ts` (`observeApproval`, `clearObservedApproval`),
`src/poll/pollEngine.ts` (`PrSnapshot.approval`, `trackApprovals`), `src/views/prStatus.ts`, `src/views/treeModel.ts`.
Docs: `README.md` (status-dot table + "PRs you approved" paragraph), `docs/design/green-when-approved.md`.
Tests: `test/unit/views/treeModel.test.ts` (screenshot scenario, green/red/fallback/authored/changes requested/unknown),
`test/unit/views/prStatus.test.ts`, `test/unit/api/review.test.ts` (PARTICIPANT approver, account-id match, approval time,
split), `test/unit/api/mappers.test.ts`, `test/unit/state/stateStore.test.ts`, `test/unit/poll/pollEngine.test.ts` (end to
end: lookup -> poll -> store -> `buildTree`: #260 earlier comment => green, later => red, fallback green/red, cleared on
unapprove, kept while unknown, authored untouched, failed lookup => unknown), `test/unit/manifest.test.ts` (README
wording). No new setting or manifest change.

## Verification (real runs, 2026-12-01)

- `npm run typecheck`: pass. `npm run lint`: pass, no output. `npm run compile`: pass (dist/extension.js 205.3 kB).
- `npm run format:check`: "All matched files use Prettier code style!".
- `npm test`: 34 files, 534 tests passed.
- Mutation check: with the split disabled in `treeModel.ts`, 9 of the new tests failed; restored, all pass.
- Swagger `participant.participated_on` description read from https://api.bitbucket.org/swagger.json today.
- `scripts/build-vsix.sh` not run. Nothing committed.

## What you must check (not verifiable here)

- Live payload: that `GET .../pullrequests/260` returns `participated_on` for your entry (the doc says so; if it is null
  the tooltip will say "Approval time not given by Bitbucket" and the fallback applies).
- #260 after refresh (`Refresh` forces the lookup): hover it. If RIKAI's comment predates your approval it is green with
  "1 earlier unread comment ignored". If it stays red the tooltip says "after your approval" (or "Review status not loaded
  yet"), which tells which case it is.
- #254 is red too: hover it. If you approved it, the same rule applies; if not, red is correct.
- Not exercised in a real Extension Host (only pure code and the tree model).

## Update: approved always green

New requirement (user: "In the PR that I am the reviewer, if I approved, turn green even I didn't read all comments"):
on a PR I review with review state `approved`, the dot is ALWAYS green, whatever is unread, before or after my approval,
and an unseen approved PR is green too. This supersedes the split rule above.

### Review of the coordinator's edit to `reasonsFor` (kept)

`approvedAsReviewer = role !== 'author' && review === 'approved'` suppresses the red and unseen-yellow reasons; the green
text names the hidden unread comments. Correct as is; I only simplified the count (it used `unreadComments +
approval.earlierUnread`; with the split gone `unreadComments` is the full unread count) and tidied the doc comment.
Authored PRs, changes requested (no dot, unread still red) and unknown state (never green) are unchanged.

### Decisions

1. Tooltip: `Green dot - you approved; 2 unread comments not counted` (`you approved this PR` when none). The unknown-state
   hint changed to `Review status not loaded yet (if you approved, the dot turns green once it loads)`, since the old
   wording promised something that no longer applies.
2. Unread comments stay unread: nothing in the store, tree, `● N new`, badge or notification path was touched (the tree
   model passes the full unread count again). Tested: comment still unread, `unreadTotal` 1, `newComments` reported.
3. The approval-time machinery is dead weight and was REMOVED, not kept: `Participant.participatedOn` and its mapping,
   `ApprovalTime`, `myApprovalTime`, `splitUnreadByApproval` (`src/api/review.ts`), `PrSnapshot.approval` and
   `trackApprovals` (`src/poll/pollEngine.ts`), `PrStatusInput.approval`, the split in `treeModel.ts`, the "Approval time
   not given by Bitbucket" tooltip line, and `PrState.approvedObservedAt` with `observeApproval` /
   `clearObservedApproval` (`src/state`). Kept: the identity-matching tests (PARTICIPANT approver, account id) in
   `review.test.ts`.
4. Persisted state: the field was only written by the unreleased build in between (no VSIX was built by me). The loader
   does not validate per-PR fields, so state that has `approvedObservedAt` loads, read flags survive, and the stray key is
   ignored and dropped when the PR is pruned (14 days). No migration code; a test covers it.

### Files (this update)

Source: `src/views/prStatus.ts`, `src/views/treeModel.ts`, `src/poll/pollEngine.ts`, `src/api/{review,types,mappers}.ts`,
`src/state/{types,stateStore}.ts`. Docs: `README.md` (table + paragraph), `docs/design/green-when-approved.md` (rewritten).
Tests rewritten to the new rule: `test/unit/views/prStatus.test.ts`, `test/unit/views/treeModel.test.ts`,
`test/unit/poll/pollEngine.test.ts` (#260 end to end: comment before and after approval => green, comment still unread,
`unreadTotal` 1, new-activity still reported, pending => not green, failed/stale lookup => unknown), `test/unit/manifest.test.ts`,
`test/unit/state/stateStore.test.ts`; split/participated_on tests removed from `review.test.ts` and `mappers.test.ts`.

### Verification (real runs after the update)

- `npm run typecheck`: pass. `npm run lint`: pass, no output. `npm run compile`: pass (dist/extension.js 202.6 kB).
- `npm run format:check`: "All matched files use Prettier code style!".
- `npm test`: 34 files, 519 tests passed (16 failed before the rewrite, as the coordinator announced).
- `scripts/build-vsix.sh` not run. Nothing committed.

### What you must check

- Refresh and look at #260: it should be green with `you approved; 1 unread comment not counted` once the review lookup
  has loaded. If it is red, hover it: `Review status not loaded yet` means the approval was not read (lookup failed or
  pending), not a rule problem.
- Not run in a real Extension Host.
