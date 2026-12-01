# Green when I approved (reviewer PRs)

Requests: "When I have reviewed and approved, turn it to green please", then (supersedes the first design): "In the PR
that I am the reviewer, if I approved, turn green even I didn't read all comments". Report:
`docs/dev-reports/10-green-when-approved.md`.

## Rule

On a PR where I am a reviewer and my review state is `approved`, the dot is **always green**: unread comments (before or
after my approval, by anyone) and an unseen/new PR do not make it red or yellow. Decided in one place,
`reasonsFor` in `src/views/prStatus.ts` (`approvedAsReviewer` suppresses the red and the unseen-yellow reasons).

The tooltip stays truthful: `Green dot - you approved; 2 unread comments not counted` (or `you approved this PR` when
nothing is unread). Only the dot changes: comments stay unread in the tree, the PR's `● N new` count, the unread badge and
the new-activity notifications; "mark as read" works as before.

## Unchanged on purpose

- PRs I authored: any unread co-worker comment stays red (the author must answer it; `review` is only computed for the
  reviewer role).
- Changes requested: no dot of its own; unread comments still make it red.
- Unknown review state (lookup pending or failed): never green. The tooltip says `Review status not loaded yet`, and when
  the dot is red because of unread comments, `(if you approved, the dot turns green once it loads)`.
- Approval detection: `myReviewState` matches my participant entry by uuid/account id whatever its role, so an approver who
  is only a PARTICIPANT counts. A PR where I am neither author nor listed reviewer is not shown at all (role classification).

## History (removed)

The first version split unread comments at my approval time (`participants[].participated_on`, with a persisted
`PrState.approvedObservedAt` fallback). It is removed because the dot no longer depends on time: `participatedOn`,
`myApprovalTime`, `splitUnreadByApproval`, `ApprovalTime`, `PrSnapshot.approval`, `observeApproval`,
`clearObservedApproval`, `trackApprovals` and the "Approval time not given by Bitbucket" line are gone. State written by
a build that stored `approvedObservedAt` still loads (the loader does not validate per-PR fields; the stray key is
ignored and disappears when the PR is pruned after 14 days); a test covers it.
