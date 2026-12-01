# Merge-ready rules and notification (design notes)

Refines the merge-ready part of the status dots (US-080..US-082, US-087; Q-65, Q-67, Q-68, Q-72). Request: the
user sets the number of approvals and who must be among the approvers, and is notified when a PR can be merged.

## Rule model (`src/api/mergeRule.ts`, no VS Code imports)

`MergeRule = { minApprovals, requiredApprovers[], anyOf[] }`. `minApprovals` is a TOTAL: distinct approvers other
than the author and me, required approvers included. Effective total = `max(minApprovals, required.length +
(anyOf non-empty ? 1 : 0))`, so naming more people than the count raises the count (reported as a setting issue).
`MergePolicy = { enabled, requiredOnlyWhenReviewer, rule, overrides[] }`; `mergeRuleFor(policy, repo)` returns the
first override whose `repo` glob matches `workspace/repo` (case-insensitive; `*` not across `/`, `?` one char),
else the global rule, else undefined when disabled or when the rule asks for nothing. An override with
`minApprovals: 0` and nobody named is therefore an opt-out for those repositories.

`mergeReadiness(pr, me, rule, requiredOnlyWhenReviewer)` (`src/api/review.ts`) answers: ready, missing required
people, `anyOf` state, approvals / needed / still-missing count (`moreApprovalsNeeded` = needed - approvals -
missing named people, so the tooltip reads "Waiting for: Rikai.Thoan, 1 more approval"), the sorted approver uuids
(identity of one approval set), who requested changes, and configured names that match no participant.
`matchesIdentifier` moved to `src/api/identity.ts` (avoids an import cycle).

## Settings (`src/config/mergeRules.ts`, pure)

`minApprovals` (default 2), `requiredApprovers` (default `["Rikai.Thoan"]`), `rules`, `notify`, all rule settings
`scope: application` (user settings only; a workspace cannot name who must approve). `minOtherApprovals` is a
deprecated alias with `deprecationMessage`: read only while the user never set `minApprovals` (detected with
`WorkspaceConfiguration.inspect`, so the contributed default does not count): total = `required.length +
minOtherApprovals` after cleaning the list, which reproduces the old behaviour. Everything is validated without
throwing: counts are floored and clamped to 0..20, blanks/duplicates/non-strings dropped, bad override entries
skipped. Each problem becomes a short sentence in `issues`, logged once and shown as ONE warning row in the tree
("Merge-ready rule needs attention (n)") whose click opens the rule editor. The controller adds the one issue that
needs identity: naming myself as required approver. Overrides inherit omitted `minApprovals`/`requiredApprovers`;
`anyOf` defaults to none and is dropped when it names a required person (it would be double-counted).

## Guided command `bitbucket-pr.configureMergeRules`

`src/commands/mergeRules.ts`: QuickPick of 1-4 or "Other number..." (InputBox 0..20), then a multi-select
QuickPick of people (`PollEngine.getKnownPeople()`: participants of looked-up PRs plus PR authors, without me,
deduped by uuid/account id; label display name, description nickname; stored value nickname else display name)
with currently required names pre-ticked, names not seen kept as "from your settings", and "Type a name..." (comma
separated). Writes `minApprovals` and `requiredApprovers` to the Global target and removes a global
`minOtherApprovals`. Per-repository rules are edited in settings.json (a button opens the setting); a guided
per-repository flow was left out. Reachable from the palette, the view title overflow menu and a "change rule" link
in the PR tooltip (a `MarkdownString` whose text is escaped and whose `isTrusted.enabledCommands` allows only this
command).

## Notification (`src/poll/mergeReadyAlerts.ts`, pure)

Verdict per authored PR: `ready` = rule satisfied AND conflict state known `clean` AND not a draft (the green-dot
condition minus unread comments); `unknown` = approvals or conflict state missing; else `notReady`.
Persisted mark per PR in `PrState.mergeReady` (pruned with the PR after 14 days): absent = never judged, `[]` =
judged not ready (armed), otherwise the approver set at the last ready judgement. Transition table:

| previous | verdict | alert | new mark |
| --- | --- | --- | --- |
| any | unknown | no | unchanged |
| any | notReady | no | `[]` (re-arm) |
| absent | ready | no (baseline: no spam on first run/restart) | approvers |
| `[]` | ready | YES | approvers |
| non-empty | ready | no (same episode, even if the approver set changed) | approvers |

The engine applies it every poll (`trackMergeReady`, returned as `PollResult.mergeReady`) regardless of the
notification settings, so enabling notifications later does not announce old state. The controller shows one toast
(`PR #N Title is ready to merge`, actions "Open in browser" -> `bitbucket-pr.openInBitbucket`, "Dismiss"; several
PRs in one poll share one toast with "Show") when `mergeReady.notify` and `notifications` is `all` or `prsOnly`.
It ignores sidebar visibility (the existing summary toast does not). No Merge button, no write call.

## Decisions worth a second look

- Same-episode set change does not re-toast. Re-toasting on every new approval would be noise; the stored set is
  kept so a future "re-notify on a changed set" is a one-line change in `nextMergeReadyMark`.
- A PR whose first known verdict is already `ready` is baselined silently, even if it truly just became ready
  between two polls before its first judgement (accepted loophole; the alternative is spam after every restart).
- Changing the rule so that an already-judged-not-ready PR is now ready DOES toast (it is a real transition).
- Unread comments do not suppress the toast although they turn the dot red.
