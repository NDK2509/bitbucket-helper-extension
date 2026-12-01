# 06 - Status dots on PR nodes

Stories: US-071..US-079 (reviewer dots, data source, accessibility, style) and US-080..US-085 (authored-PR rules,
merge-ready, conflicts, freshness, changes requested). Not built: US-079 (badge mode), US-086 (branch rules),
US-087 (notify / merge), Q-ids stay with the BA.

## Request

1. "If I approved the PR, green. If I have a comment, red. If I haven't seen or haven't reviewed yet, yellow."
2. Extra: "Same as my PR, comment from co-workers -> red. PR has conflict -> yellow. Rikai.Thoan approved and another one
   approved -> green, the PR can be merged."

## Behaviour as built

Precedence red > yellow > green; at most one dot; implemented once in `src/views/prStatus.ts` (`reasonsFor`), which
yields the dot, the tooltip and the screen-reader text.

| Dot | PRs I review | PRs I authored |
| --- | --- | --- |
| red | unread comments by others (existing US-012/013 model; mark-as-read clears) | same |
| yellow | PR unseen (not opened / not marked read), or my state is `pending` (neither approved nor changes requested) | merge conflict (known), or unseen (rare, own PRs are baselined read) |
| green | I approved | ready to merge: required approvers approved AND >= `minOtherApprovals` others AND nobody requested changes AND conflict state known `clean` AND not a draft |
| none | I requested changes; state unknown | nothing applies, draft, or approvals/conflict unknown |

Decisions:

- Unknown never claims anything: no green and no review/conflict yellow from missing data (US-072, US-080).
- Merge-ready + conflict is yellow, not green, and the tooltip says "..., but the merge conflict blocks merging".
- Changes requested (by anyone) on my own PR blocks green and is listed ("Changes requested by X") with no dot (US-085).
  My own changes requested on a reviewed PR: no dot, "You requested changes" (US-078).
- "Other" approvers = approved participants who are not me, not the PR author, not a required approver.
- Tooltip: first line `<Colour> dot - <reason>` (US-076), then `Also: ...` for suppressed reasons, then explanatory
  facts ("Waiting for: Rikai.Thoan", "Needs 1 more approval", "Merge status not loaded yet", "Review status not loaded
  yet", "Based on approvals and conflicts only" under a green authored dot). `accessibilityInformation.label` =
  `#id title, reasons` without colour words.
- Icon: the dot REPLACES the PR icon (`circle-filled`, themed colour). The old blue tint for new PRs was removed because
  every unseen PR now has a dot. Draft state remains in the tooltip. `statusDots.style = shape` uses `error` / `warning`
  / `pass-filled`. Colours are contributed theme colours `bitbucketPr.statusDot.red|yellow|green` defaulting to `charts.*`.
- I left the existing Activity Bar badge unchanged (unread items). `badge.mode` (US-079, Could) is not built.

## Findings (Bitbucket API, swagger.json fetched 2026-12-01)

- `participants[]` item: `user`, `role` (PARTICIPANT|REVIEWER), `approved`, `state` (approved|changes_requested|null),
  `participated_on`. Swagger: only returned "when an API requests a pull request by id"; `reviewers` likewise. So approval
  data rides on the existing `getPullRequest` lookup (same request that decides the reviewer role); no new endpoint.
- The swagger `account` schema lists only `display_name` and `uuid`. `nickname` and `account_id` are not in the schema
  (additionalProperties true); the mapper reads them when present. "Rikai.Thoan" is probably a nickname or display
  name; matching tries nickname, display name, account id and uuid, case-insensitively.
- Conflicts: two documented candidates. (a) `GET .../pullrequests/{id}/conflicts` 302-redirects to a file-conflicts list;
  an empty list is not documented as "clean" and this client deliberately does not follow redirects. (b)
  `GET .../pullrequests/{id}/mergeability/checks` (scope `read:pullrequest:bitbucket`) returns `values[]`; the
  `git_mergeability_check` has `status` PASSED|FAILED|PENDING|SKIPPED|UNKNOWN and `reason` clean|conflicts|merge_impossible,
  and the swagger states UNKNOWN "doesn't imply the pull request is conflict-free". I chose (b) because it is the only
  signal with an explicit "clean" answer, so "no conflict" is justified by the payload rather than inferred from an empty
  list. Only FAILED+conflicts and PASSED+clean are mapped; everything else (and any error) is unknown. Diffstat `merge`
  statuses and `POST /merge` are not used. NOTE for `ba`: US-083/S14 name `/conflicts`; please add
  `mergeability/checks` to S14 (it has its own 429 bucket "mergeability request rate limit", can return 500 when custom
  merge checks are configured, and may be slower; both are tolerated as unknown).
- Does approving bump `updated_on`? Unknown (no official statement). Hence the time-based refresh below.

## Freshness and cost (US-075, US-084)

- Approval/conflict answers are cached per PR with `fetchedAt`; refreshed after `statusDots.reviewRefreshMinutes`
  (reviewed PRs) or `mergeReady.refreshMinutes` (authored PRs; default 10 each, min 2), or when `updated_on` changes.
- `PollEngine.expireStatus(minAge)` forces older answers due: manual refresh (age 0), sidebar reveal and window focus
  after 5 min away (age 2 min), wired in `controller.ts` / `extension.ts`. Retry delays are cleared by it.
- Failed refresh keeps the earlier answer up to 3 intervals (`STALE_ANSWER_INTERVALS`), then unknown; retried after 5 min.
  A PR with a known role is never hidden because its approval lookup failed.
- Caps per poll: 25 detail lookups (existing, now shared with approvals), 15 conflict checks. BA suggested one cap of 30
  per manual refresh; mine are two caps (deviation, remainder continues on the next poll).
- `statusDots.enabled = false`: no participants, approval or conflict request at all, no dots, no tooltip status text.
  `mergeReady.enabled = false` (or no condition configured): no participants request for authored PRs; conflict checks
  still run because yellow-conflict is independent.
- Authored PRs that list `participants` in the list payload (not documented) need no lookup.
- Cost at defaults: reviewed PR 6 req/h; authored PR 12 req/h. Existing test of "trusts non-empty reviewers list without a
  lookup" changed: the role is still trusted, but one lookup now fetches my approval.
- Not built: change-hint on `comment_count` alone (only `updated_on`), single global cap of 30, governor priority (US-052
  governor does not exist in code), badge mode, branch rules, notifications, "required approver not found" notice.

## Settings (all `bitbucketPr.*`)

`statusDots.enabled` (true), `statusDots.style` (dot|shape), `statusDots.reviewRefreshMinutes` (10),
`mergeReady.enabled` (true), `mergeReady.requiredApprovers` (["Rikai.Thoan"], `scope: application` = user settings only),
`mergeReady.minOtherApprovals` (1), `mergeReady.requiredOnlyWhenReviewer` (false), `mergeReady.refreshMinutes` (10).
Concern for `ba` (Q-65): the default embeds a personal name; fine for this local build, should be `[]` before publishing.

## Files

New: `src/api/review.ts` (my review state, merge readiness, identifier matching; vscode-free), `src/views/prStatus.ts`
(pure dot/tooltip function), `test/unit/api/review.test.ts`, `test/unit/views/prStatus.test.ts`.
Changed: `src/api/{types,mappers,client}.ts` (participants, nickname, `getConflictState`, `mapConflictState`),
`src/poll/pollEngine.ts` (detail cache with participants, refresh/expire/stale logic, conflict checks, config),
`src/views/{treeModel,prTreeProvider}.ts`, `src/config/{parse,settings}.ts`, `src/controller.ts`, `src/extension.ts`,
`package.json` (settings, colors), `README.md` (Status dots section, settings table, limitations), tests:
`pollEngine`, `treeModel`, `mappers`, `client`, `parse`, `manifest`.

## Verification (real runs, 2026-12-01)

- `npm run typecheck`: pass. `npm run lint`: pass, no output. `npm run compile` (typecheck + esbuild): pass, dist 155.3 kB.
- `npm run format:check`: "All matched files use Prettier code style!". `npm test`: 27 files, 368 tests passed.
- `scripts/build-vsix.sh` not run. Nothing committed.

## Unverified

- Everything against the live API: participants payload shape (incl. nickname/account_id), `mergeability/checks`
  shape and availability with API tokens, whether approving bumps `updated_on`, its separate rate limit.
- VS Code rendering (theme colour defaults, `accessibilityInformation`, view reveal/focus triggers): not run in an
  Extension Host; only the pure parts and the manifest are tested.
- If the mergeability endpoint is unusable for the token, authored PRs never go green (green requires a known clean
  state, per US-080) and never yellow-for-conflict. This is the intended safe failure but would look like a missing feature.

## Next steps

`ba`: reconcile S14 with `mergeability/checks`; decide Q-65 default and whether green may ignore an unknown conflict state.
Then, if wanted: badge mode (US-079), change-hint on comment_count, governor priority.
