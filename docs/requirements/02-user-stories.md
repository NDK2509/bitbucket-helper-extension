# 02 - User Stories

Status: draft v1 (BA) - 2026-11-30, extended 2026-12-01 (PR status dots, merge-ready rule, attach comments to Claude US-093..US-104), extended 2026-12-03 (start a NEW Claude session when none is linked, US-105..US-118). Priority = MoSCoW. MVP = the "M" stories in epics E1-E4 (see [04-roadmap](04-roadmap.md)).
Conventions: command IDs `bitbucket-pr.*`, settings `bitbucketPr.*` (AGENTS.md). Endpoint names refer to [05-nfr-and-api-notes](05-nfr-and-api-notes.md). Items marked `ASSUMPTION:` / `OPEN:` map to [03-open-questions](03-open-questions.md).

Glossary: **new** = not yet seen by the user since it was first fetched (unread). **Relevant PR** = an OPEN PR where I am author, reviewer, or (Could) participant; in explicit mode only within configured repos, in auto/both mode across all workspaces/repos I can access (epic E7; ASSUMPTION: Q-04, Q-30..Q-39). **Thread** = a root comment plus replies. **Hot repo** = explicit repo, or repo with a tracked reviewer PR (polled every tick). **Cold repo** = accessible repo with no known relevant PR (visited by the budgeted sweep). **Sweep** = round-robin visit of cold repos.

## Epic index

| Epic | Title | Stories |
|------|-------|---------|
| E1 | Connect to Bitbucket (setup and auth) | US-001..US-004 |
| E2 | Polling engine | US-005..US-009 |
| E3 | Sidebar view | US-010..US-018, US-071..US-092 (PR status dots incl. authored-PR conflict and merge-ready rules, added 2026-12-01; US-088..US-092 = user-configurable merge-ready rule and notification, clarification 2026-12-01) |
| E4 | Connect to the Claude Code session (the "Claude-session epic"; the request called it E5 - in this file E5 is Settings, so the new stories live here) | US-020..US-026, US-064..US-070 (session picker, added 2026-11-30), US-093..US-104 (attach comments to Claude and fix them all at once, added 2026-12-01), US-105..US-118 (start a NEW Claude session for a PR when none is linked, added 2026-12-03) |
| E5 | Settings, state and diagnostics | US-030..US-033 |
| E6 | Later phases (not MVP) | US-040..US-046 |
| E7 | Auto-discovery of all PRs relevant to me (phase P1.2, added 2026-11-30) | US-047..US-063 |

---

## E1 - Connect to Bitbucket

### US-001 Store credentials securely (Must)
As a developer, I want to enter my Bitbucket API token once, so that the extension can read my PRs without me re-entering it.
- Given no credentials are stored, When I run `bitbucket-pr.signIn`, Then I am prompted for my Atlassian account email and API token (input masked), and both are saved only in `SecretStorage`.
- Given credentials are stored, When I inspect `settings.json`, logs and the output channel, Then neither the token nor the Authorization header appears anywhere.
- Given credentials are stored, When I run `bitbucket-pr.signOut`, Then they are deleted, polling stops, the sidebar shows the signed-out state with a "Sign in" action, and local unread state is kept (not wiped).
- Notes: prompt text lists the minimum scopes (see 05). ASSUMPTION: auth = API token with Basic (email:token); Bearer is an alternative (Q-02).

### US-002 Validate the connection (Must)
As a developer, I want immediate feedback that my token works, so that I do not wait a whole poll interval to find out it does not.
- Given I just entered credentials, When they are saved, Then the extension calls `GET /2.0/user` and shows "Signed in as <display name>" or a specific error (401 bad credentials, 403 missing scope, network).
- Given a 401/403 later during polling, When detected, Then polling pauses, a single non-spammy notification offers "Sign in again", and the sidebar shows an auth-error node.

### US-003 Choose repositories to watch (Must)
As a developer, I want to say which repositories to watch, so that polling stays small and fast.
- Given the setting `bitbucketPr.repositories` (array of `workspace/repo_slug`), When it has entries, Then only those repos are polled.
- Given the setting is empty and the workspace's git remote points to bitbucket.org, When the extension activates, Then it proposes that repo (parsed from `git remote`) and asks to confirm before saving (ASSUMPTION: Q-03 default = current workspace repo + explicit list).
- Given a configured repo is not accessible (404/403), When polled, Then that repo shows an error node and other repos continue.

### US-004 Optional: watch by user across a workspace (Could)
As a developer with many repos, I want to watch all PRs I authored in a workspace, so that I do not list every repo.
- Given `bitbucketPr.workspaces` is set, When polling, Then `GET /workspaces/{workspace}/pullrequests/{selected_user}` is used for authored PRs.
- OPEN: this endpoint covers PRs authored by a user only (not "reviewing"); see Q-04.
- SUPERSEDED 2026-11-30 by US-047/US-049 (Must, epic E7), which also enumerate the workspaces automatically. Build US-049 instead of this story.

---

## E2 - Polling engine

### US-005 Poll on an interval (Must)
As a developer, I want Bitbucket polled automatically, so that new activity shows up without action from me.
- Given the setting `bitbucketPr.pollIntervalSeconds` (default 120, minimum 30), When VS Code is open and I am signed in, Then each interval the extension fetches PRs and comments for watched repos.
- Given the interval is set below the minimum, When the setting is read, Then it is clamped to 30 and a one-time warning is logged.
- Given a poll is still running when the next tick fires, Then the new tick is skipped (no overlapping polls).
- ASSUMPTION: default 120 s (Q-05).

### US-006 Incremental fetch (Must)
As a developer, I want only changes since the last poll fetched, so that I stay inside rate limits.
- Given a previous successful poll at time T, When polling, Then PR lists are requested sorted by `-updated_on` and paging stops at the first PR with `updated_on` older than T (minus a small safety overlap).
- Given a PR's `updated_on` or `comment_count` changed vs stored state, When detected, Then its comments are fetched (sorted newest-first or filtered by `updated_on > T`, whichever the verified API behavior supports) and diffed against stored comment IDs.
- Given nothing changed, Then the poll performs only the list requests (no per-PR calls).

### US-007 Manual refresh (Must)
- Given the sidebar is visible, When I click the refresh button or run `bitbucket-pr.refresh`, Then a poll runs immediately, with a progress indicator, and the interval timer resets.
- Given I click refresh repeatedly, Then requests are not sent more often than once per 5 seconds (debounced).

### US-008 Rate-limit and error backoff (Must)
- Given Bitbucket answers 429, When it happens, Then the extension honors a `Retry-After` header if present, otherwise backs off exponentially (interval x2 up to 15 min), shows a status-bar warning, and resumes the normal interval after a success.
- Given a network error or 5xx, Then it retries at the next tick with backoff and never crashes activation; the sidebar shows "Last updated <time>, offline/retrying".
- Given response header `X-RateLimit-NearLimit: true`, Then the extension doubles the interval until the header disappears (see 05).

### US-009 Pause and resume polling (Should)
- Given I run `bitbucket-pr.pausePolling`, Then no automatic polls run until `bitbucket-pr.resumePolling`; status bar shows "paused".
- Given the VS Code window loses focus for more than N minutes (ASSUMPTION N = 10; setting `bitbucketPr.pollWhenUnfocused`, default true), When the setting is false, Then polling slows to 5x the interval until focus returns.

---

## E3 - Sidebar view

### US-010 Activity Bar container with PR tree (Must)
As a developer, I want a "Bitbucket PRs" icon in the Activity Bar, so that PRs are one click away.
- Given the extension is active, Then an Activity Bar container "Bitbucket PRs" exists with a view "Pull Requests".
- Given I am signed in and PRs exist, When I expand the view, Then I see groups "Authored by me", "Reviewing" (ASSUMPTION: Q-04), each with PR nodes labelled `#<id> <title>` and description `<source> -> <destination>`, state icon (OPEN/DRAFT) and counts (comments, open tasks).
- Given no PRs, Then a welcome message explains why (not signed in / no repos / nothing open) with the relevant action button.

### US-011 Comments under each PR (Must)
- Given a PR node, When expanded, Then it lists comment threads (root comments), each labelled `<author>: <first 60 chars>` with description file path and line for inline comments, or "General" for global ones; replies appear as children of the thread.
- Given a comment is resolved (`resolution` present), Then it is shown dimmed with a check icon; default view hides resolved threads (US-017).
- Given a deleted comment (`deleted: true`), Then it is not shown.

### US-012 New/unread markers and badge (Must)
As a developer, I want new things highlighted, so that I can tell what changed since I last looked.
- Given a PR or comment first seen in the latest poll, Then its node shows a "new" marker (bold label + dot icon) and the PR node shows the count of new comments.
- Given there are N unread items in total, Then the view badge shows N (hidden when 0).
- Given the first poll after install/sign-in, Then existing items are baselined as **read** (no flood of "new" items) (ASSUMPTION: Q-10).
- Given a comment I authored myself, Then it is never marked new.
- Given a comment is edited (`updated_on` changes), Then it is not re-marked new in the MVP (OPEN: Q-11).

### US-013 Mark as read (Must)
- Given a new item, When I click it (open) or run "Mark as read" from its context menu, Then its marker clears and the badge decrements.
- Given I run `bitbucket-pr.markAllRead`, Then all markers clear and the badge hides.
- Given I restart VS Code, Then read/unread state is unchanged (US-030).

### US-014 Open in browser (Must)
- Given a PR node, When I choose "Open in Bitbucket", Then `links.html.href` opens in the default browser.
- Given a comment node, Then its own `links.html.href` opens (deep link to the comment).

### US-015 Notification for new activity (Should)
- Given `bitbucketPr.notifications` = `all|prsOnly|commentsOnly|off` (default `all`), When a poll finds new items, Then ONE aggregated toast is shown per poll ("2 new comments on PR #12, 1 new PR #15") with actions "Show" (focus the view) and "Open Claude session" (only if a single PR is involved and a link exists).
- Given VS Code is focused on the view already, Then no toast is shown (badge only).
- Given the same item was notified before, Then it is never notified again.

### US-016 Filter by role (Should)
- Given the view title toolbar, When I toggle filters, Then I can show/hide "Authored by me" and "Reviewing" groups; choice is remembered.

### US-017 Unresolved-only filter (Should)
- Given the toggle "Hide resolved" (default on), When on, Then resolved threads are hidden and PR counts show only unresolved.

### US-018 Status bar summary (Could)
- Given unread N > 0, Then a status-bar item shows `$(git-pull-request) N`; clicking it focuses the view.

### PR status dots (added 2026-12-01; stories US-071..US-079)

User request (verbatim): "If I approved the PR, please add a green dot to notify me. If I have a comment, add the red dot. If I haven't seen or haven't reviewed yet, add the yellow dot". Intent: every PR node in the sidebar carries at most one colored dot that tells me at a glance whether I need to act (red/yellow) or have already done my part (green). Purely local presentation of data the poller already has, plus one new data need (my approval state, US-075). Nothing is written to Bitbucket.
Defaults being built in parallel by `senior-dev` (taken from the caller; each ambiguity is an OPEN item in 03, Q-51..Q-60):

| Dot | Default meaning | Source of truth |
|-----|-----------------|-----------------|
| Green | PRs I REVIEW: I approved and nothing new needs me. PRs I AUTHORED (extra request 2026-12-01): merge-ready = every required approver approved AND at least `minApprovals` people in total approved (author excluded, required approvers included), both configurable globally and per repo (US-081 as superseded by US-088/US-089; the old `minOtherApprovals` is deprecated, US-092). | My participant entry (`approved` true) for reviewer PRs; all participants for authored PRs (US-075) |
| Red | Unread comment activity by someone other than me (co-workers) on this PR, for PRs I review AND PRs I authored; "mark as read" clears it. | Existing unread model (US-012/013), no extra requests |
| Yellow | PRs I review: the PR is unseen/new to me, OR I am a reviewer who has neither approved nor requested changes. PRs I authored: the PR has a merge conflict (US-083). | US-012 "new" flag; my participant entry (US-075); conflicts check (US-083) |
| none | None of the above apply (for example: authored PR with no unread comment, no conflict and not yet merge-ready; I requested changes; non-OPEN). | - |

Extra requirement 2026-12-01 (verbatim): "Same as my PR, if there is a comment from co-workers, please add the red dot. If a PR has conflict, add the yellow dot. If there are Mr Rikai.Thoan approved and another one approved, add the green dot for notify me the PR can be merged". It adds the authored-PR rules (US-080..US-087) and supersedes the earlier default "own PRs never get green / only red". A merge conflict overrides green (yellow wins by precedence).

Clarification 2026-12-01 (verbatim): "I mean I can setting the number of approvals and who must be in the approval to notify me that the PR can be merged". Meaning: the merge-ready rule is NOT hard-coded to "Rikai.Thoan + one other". The user configures (a) the total number of approvals and (b) who must be among the approvers, and the extension notifies (dot AND a one-time toast) when a PR of mine becomes merge-ready under that rule. This supersedes the fixed wording of US-081/US-082/US-087 (see the UPDATE lines there) and adds US-088..US-092. Rikai.Thoan stays only as the local-build default of `requiredApprovers`.

Precedence when several apply: red > yellow > green. Glossary additions: **dot state** = one of `red`, `yellow`, `green`, `none`, computed by a pure function from `{role, isNew, unreadCommentCount, myReviewState, prState}`; **my review state** = `approved` | `changesRequested` | `none` | `unknown`.

### US-071 Single status dot per PR node with fixed precedence (Must)
As a developer, I want one clear dot per PR, so that I can scan the list and see where I am needed.
- Given a PR node, Then it shows exactly zero or one dot, computed by one pure function `computeDotState` (no UI or API access inside) from the inputs in the glossary; the tree item only renders its result.
- Given red and yellow both apply, Then the dot is red; given yellow and green both apply, Then yellow; given red and green both apply, Then red.
- Given no condition applies, Then no dot is shown (no grey/placeholder dot).
- Given a PR node, Then the dot coexists with the existing PR cues (OPEN/DRAFT state, counts, linked-session `link` icon of US-069, new/unread marker of US-012); it must not hide or replace them.
- Given the PR role is `author` (US-053 precedence, so also when I am author and reviewer), Then the dot follows the authored rules of US-080: red (unread comments), yellow (merge conflict only; never review-based yellow, and new-yellow cannot occur because own PRs are baselined as read, US-012), green only as merge-ready (US-081), never "I approved" green. UPDATE 2026-12-01: this replaces the earlier rule "red or none".
- Given the dot state changes between polls, Then the tree item refreshes without collapsing or scrolling the tree.
- Given `computeDotState` is unit-tested, Then the test table covers every combination of role x isNew x unread>0 x reviewState x prState (see test notes below).

### US-072 Green dot: I approved (Must)
As a reviewer, I want a green dot on PRs I already approved, so that I know I need do nothing there.
- Given I am not the author and my participant entry has `approved` true (or `state` = `approved`), And no unread comment from others exists, And the PR is not new, When the tree renders, Then the PR shows a green dot with tooltip "Green dot - you approved this PR".
- Given I approved, And a new comment by someone else arrives (unread), Then the dot turns red (precedence) and returns to green when I mark it read.
- Given I approved and later un-approve on Bitbucket, When the next state refresh sees `approved` false, Then the green dot disappears and, if I am still a reviewer with no request-changes, turns yellow.
- Given I authored the PR, Then this story does not apply; green on my own PR means merge-ready and is specified in US-081 (Q-52 answered by the extra request).
- Given my review state is `unknown` (not yet fetched or request failed), Then no green dot is shown (never show green on unverified data).

### US-073 Red dot: comment activity for me (Must)
As a developer, I want a red dot when there are comments I have not seen, so that review feedback is not missed.
- Given a tracked PR has at least one unread comment (US-012) whose author is not me, When the tree renders, Then the PR shows a red dot with tooltip "Red dot - N unread comment(s)" (N from the existing per-PR unread count).
- Given I click the PR (open) or run "Mark as read" on the PR or on all (US-013), Then the red condition clears and the dot is recomputed (yellow/green/none) at once, and the state persists across restarts (US-030).
- Given a comment I wrote myself, Then it never produces red (US-012 rule unchanged).
- Given the first poll after install/sign-in or the first visit of a repo (US-054), Then existing comments are baselined as read and produce no red dot.
- Given a comment is edited, Then no red (Q-11 default unchanged); given a new reply arrives on a resolved thread, Then red (Q-11 default: shown again).
- Given a thread is resolved by someone else while unread comments remain, Then red stays until the comments are marked read (resolution does not clear unread).
- Given the user's intent could mean other things (unresolved threads that mention or reply to me; comments I wrote), Then the default above applies until Q-51 is answered; the dot function takes the red condition as one boolean input so a different rule changes one place only.

### US-074 Yellow dot: unseen or not yet reviewed (Must)
As a reviewer, I want a yellow dot on PRs I have not looked at or not reviewed, so that review requests do not sit unnoticed.
- Given a PR is new (first seen after the baseline, US-012 "new" flag) and has no red condition, Then it shows a yellow dot with tooltip "Yellow dot - new pull request".
- Given the PR is new and I click it (open) or mark it read, Then the new flag clears; the dot is recomputed (it may stay yellow for the review reason below).
- Given I am a reviewer (role `reviewer`, not author) and my review state is `none` (neither approved nor changes requested), Then the PR shows a yellow dot with tooltip "Yellow dot - awaiting your review", independent of the new flag and of mark-as-read (it clears only when I approve or request changes on Bitbucket).
- Given my review state is `unknown`, Then no review-based yellow dot is shown (only the new-flag reason can produce yellow) and the PR tooltip says "Review status not loaded yet".
- Given I am a participant who is not an explicit reviewer (US-058, Could), Then no review-based yellow (I was not asked to review).
- Given the first run after install, Then PRs where I am a reviewer and have not approved show yellow (rule is state-based, not new-flag-based); this can be many dots at once and is accepted (OPEN: Q-57).
- Given a draft PR where I am a reviewer, Then it is treated like any other (no special case; OPEN: Q-59).

### US-075 Data source and freshness of my review state (Must; gated on spike S13)
As a developer, I want the extension to know whether I approved, so that green and the review-based yellow are trustworthy.
Verified facts (swagger, 2026-12-01; see [05 section 8](05-nfr-and-api-notes.md)): approval lives in the `participants` list (`role` PARTICIPANT/REVIEWER, `approved` boolean, `state` `approved`/`changes_requested`/null, `participated_on`); the `pullrequest` schema says "the API only returns this list when an API requests a pull request by id". `reviewers` carries accounts only (no approval flag). Whether the PR list can return `participants` via `fields=` and whether approving changes `updated_on` are `UNVERIFIED:` (no official statement found).
- Given a tracked PR where I am reviewer (or participant, Could), When its review state is unknown or older than the refresh interval, Then it is fetched with `GET .../pullrequests/{id}` (or the cheaper source S13 proves, for example `fields=+values.participants` on the list) and my entry is found by matching `participants[].user.uuid` to my uuid (`GET /user`, E-1).
- Given the refresh interval setting `bitbucketPr.statusDots.reviewRefreshMinutes` (default 10, min 2; ASSUMPTION Q-56), When the interval has passed, Then review state is re-fetched for reviewer PRs only, sequentially, through the request governor (US-052) at lower priority than authored/hot/comments, and counted in `Cm`.
- Given a PR's `updated_on` or `comment_count` changed (existing change detection, US-006), Then its review state is refreshed in the same pass (cheap hint) even if the interval has not passed.
- Given the sidebar is revealed after being hidden or the window regains focus after more than 5 minutes, Then review state of visible reviewer PRs older than 2 minutes is refreshed (debounced, honors the 5 s manual-refresh rule), so a browser-side approval shows within seconds of returning.
- Given I click manual refresh (US-007), Then review state of all tracked reviewer PRs is refreshed regardless of age (bounded by a cap of 30 PRs per refresh; remainder on next tick).
- Given authored PRs, Then participants are fetched too, but only for the merge-ready rule (US-081/US-084) and only when `bitbucketPr.mergeReady.enabled` is true; with it false, no request is made for authored PRs. UPDATE 2026-12-01 (earlier text said none were needed).
- Given the request fails (401/403/429/5xx/timeout), Then the last known state is kept for up to 3x the refresh interval and then becomes `unknown` (no dot from review state); auth/rate-limit flows of US-002/US-008 apply; no extra notifications.
- Given the response contains no entry for me, Then my review state is `none` (reviewer with no action yet), not an error.
- Given `state` is `changes_requested` (or `approved` false with `state` `changes_requested`), Then my review state is `changesRequested`; given `approved` true or `state` `approved`, Then `approved`. If both fields disagree, `state` wins, and the disagreement is logged as a count only.
- Given the budget (US-052, 600 req/h), Then worst case extra cost = reviewer PRs x (60 / refresh minutes) per hour (10 reviewer PRs at 10 min = 60/h); the poll interval stretch rule applies if the budget is exceeded.
- Given logs, Then only counts and status codes are logged (no names, no PR content, NFR-S4).
- Staleness note: if S13 shows that approving does NOT change `updated_on`, the interval/focus/refresh triggers above are the only freshness mechanism and the README says "approval changes made in the browser can take up to <interval> to show; click refresh for immediate"; if it does change `updated_on`, the change-hint path covers most cases and the interval can be raised.

### US-076 Accessible dots: text, screen reader, not color alone (Must)
As a developer who may be color-blind or use a screen reader, I want the meaning of each dot in text, so that I never depend on color.
- Given a PR node with a dot, Then its tooltip's first line is `<Color> dot - <reason>` exactly as in US-072..US-074 (the color word is spelled out), and further lines list other reasons that were suppressed by precedence (for example "Also: awaiting your review").
- Given the tree item, Then `accessibilityInformation.label` contains the PR label plus the same reason text (no color word needed), so a screen reader announces "PR #12 title, 2 unread comments".
- Given no dot, Then the tooltip still states the review state when known ("You requested changes", "Review status: not loaded"), so absence of a dot is never ambiguous.
- Given the dot colors, Then they use theme colors contributed as `bitbucketPr.statusDot.green|red|yellow` (defaults reference `charts.green`, `charts.red`, `charts.yellow`/`editorWarning.foreground`), so users and high-contrast themes can override them (NFR: 05 section 1.5 accessibility).
- Given the default dot rendering, Then the three colors differ in more than hue where the platform allows (see US-077 for shape variant); at minimum the text above is always present.

### US-077 Color-blind-safe style and on/off switch (Should)
- Given setting `bitbucketPr.statusDots.style` = `dot` (default, matches the request) | `shape`, When `shape`, Then green uses a check-circle glyph, red a filled-circle-with-exclamation or `error`-like glyph, yellow a `warning`/ring glyph (exact codicons chosen by the developer; shapes must be distinguishable in grayscale), and tooltips are unchanged.
- Given setting `bitbucketPr.statusDots.enabled` (default true), When false, Then no dots are shown and no review-state requests are made (US-075 is skipped; saves budget).
- Given either setting changes, Then the tree refreshes without a reload.
- ASSUMPTION: Q-54; red/green is the most common color-blind confusion pair, so the shape style exists even though the request names only colors.

### US-078 Edge states: changes requested, merged/declined, drafts, re-approval (Should)
- Given my review state is `changesRequested` (I requested changes), And no red/new condition, Then no dot is shown (neither yellow, because I did review, nor green, because I did not approve), and the tooltip says "You requested changes" (OPEN: Q-53; default none).
- Given someone else requested changes on a PR I authored, Then no dot from that alone (red only via unread comments) and it blocks green (US-085); OPEN: Q-53.
- Given a PR is MERGED, DECLINED or SUPERSEDED, Then it is not in the tree (open-only, Q-17/Q-34) so no dot exists; if one is ever shown (future "recently closed"), its dot state is `none`.
- Given a PR is a draft and I am a reviewer, Then the same rules apply (Q-59).
- Given I approved and new commits are pushed, Then Bitbucket decides: if it resets approvals (repo setting, `UNVERIFIED:` how it appears in the payload) my `approved` becomes false and yellow returns at the next refresh; the extension does not compare commit hashes itself (Q-60).
- Given I am removed as reviewer, Then the PR drops from "Reviewing" (US-053) and so does its dot.

### US-079 Activity Bar badge reflects attention (Could)
- Given the existing view badge (US-012) counts unread items, Then it stays the default (`bitbucketPr.badge.mode` = `unreadItems`).
- Given the setting is `attentionPrs`, Then the badge shows the number of PRs whose dot is red or yellow (tooltip "3 pull requests need attention: 2 red, 1 yellow"), hidden when 0; `off` hides the badge.
- Given either mode, Then the badge never counts green PRs and updates in the same refresh as the dots.
- OPEN: Q-55 whether the user wants this at all; the status-bar item (US-018) follows the same mode when present.

### Authored-PR rules: co-worker comments, conflicts, merge-ready (extra request 2026-12-01; stories US-080..US-087)

Known facts used (swagger, 2026-12-01; details and `UNVERIFIED:` items in [05 section 8](05-nfr-and-api-notes.md)): approval and request-changes state live in `participants[]` (`approved`, `state`), returned only by PR-by-id; a PR-level conflicts endpoint `GET .../pullrequests/{id}/conflicts` exists (redirects to the repository file-conflicts list, items `{path, scenario, message}`); branch restrictions of kind `require_approvals_to_merge`, `require_no_changes_requested`, `require_passing_builds_to_merge`, `reset_pullrequest_approvals_on_change` etc. exist; merge is `POST .../merge` (write scope, out of scope here).

### US-080 Dot semantics for PRs I authored (Must)
As an author, I want my own PRs to show when co-workers commented, when they are blocked by a conflict, and when they are ready to merge, so that I know what to do next.
- Given a PR where I am author (US-053 precedence), When the dot is computed, Then: red if there is an unread comment by someone other than me (US-073, same rule as for reviewer PRs); else yellow if the PR has a merge conflict (US-083); else green if merge-ready (US-081); else no dot.
- Given unread comments exist and the PR is also conflicted or merge-ready, Then red wins (precedence); the tooltip lists the other facts as extra lines (US-076).
- Given the conflict state or the approvals are `unknown` (not yet fetched, request failed), Then neither yellow-conflict nor green is shown (never show green on unverified data) and the tooltip says "Merge status not loaded yet".
- Given I authored the PR and also the review-based rules of US-072/074 would apply, Then they do not (author wins).
- Given the comment is from a co-worker, Then "co-worker" = any user whose account is not mine; bots count (no filtering in this slice, OPEN: Q-66).

### US-081 Green dot: PR is ready to merge (Must)
UPDATE 2026-12-01 (clarification): the approval condition below ("at least `minOtherApprovals` other accounts") is SUPERSEDED by US-088: the rule is `minApprovals` total approvals (author excluded, required approvers included) AND all `requiredApprovers` approved, resolved per repo by US-089. Everything else in this story (no conflict, no unread comment, no change request, draft, disabled switch, tooltip basis) is unchanged. The tooltip example "approved by Rikai.Thoan and 1 other" remains correct for the defaults.
As an author, I want a green dot when the people I need have approved, so that I know I can merge.
- Given a PR I authored, And every account in `bitbucketPr.mergeReady.requiredApprovers` (default `["Rikai.Thoan"]`, ASSUMPTION Q-65) has an approved entry in `participants`, And at least `bitbucketPr.mergeReady.minApprovals` accounts in total (default 2, includes the required approvers, excludes the author; was `minOtherApprovals`, deprecated, US-092) have approved, And no conflict exists, And no unread comment exists, And no blocking change request exists (US-085), When the tree renders, Then the PR shows a green dot with tooltip "Green dot - ready to merge: approved by Rikai.Thoan and 1 other".
- SUPERSEDED by US-088: the "other approvers" concept is gone; any non-author account with an approval counts toward `minApprovals`, required approvers included (Q-67 answered by the clarification: the number is the user's choice). No seniority or team check (Q-76/Q-77).
- Given only the required approver approved (0 others) or only others approved (required missing), Then no green; tooltip (no dot, line) says "Waiting for: Rikai.Thoan" or "Needs 1 more approval".
- Given the required list is empty, Then only `minApprovals` applies (for example 2 = "any two people"); given `minApprovals` is 0 AND the required list is empty, Then green is never shown (a rule with no condition is treated as disabled, with a one-time log line). Full edge table in US-088.
- Given `bitbucketPr.mergeReady.enabled` is false, Then authored PRs never show green and no participants request is made for them.
- Given a PR is green and a reviewer un-approves, a conflict appears, or a co-worker comments, Then the dot changes at the next refresh (green -> none/yellow/red).
- Given the PR is a draft, Then no green (a draft is not mergeable by intent; OPEN: Q-59 for reviewer drafts).
- Given the extension shows green, Then it makes NO claim that Bitbucket will accept the merge (branch restrictions, builds, tasks are checked by Bitbucket); tooltip footer says "Based on approvals and conflicts only" (see US-086 for optionally respecting branch rules).

### US-082 Required approvers: configuration and identity matching (Must)
UPDATE 2026-12-01: this story keeps ownership of identity matching (nickname / display name / account id / uuid). The setting may now also be overridden per repo (US-089) and edited through the guided command (US-090); the merge-ready evaluation (counting, all-of semantics) lives in US-088.
As a developer, I want to name the required approver once, so that "Mr Rikai.Thoan approved" is evaluated correctly.
- Given the setting `bitbucketPr.mergeReady.requiredApprovers` (string array, user scope only, not applicable from workspace settings, NFR-D5 style), When it contains entries, Then an entry matches a participant if, compared case-insensitively and after trimming, it equals the account's `nickname`, `display_name`, `account_id` or `uuid` (braced or not); a match on several accounts is ambiguous.
- Given an entry matches no participant on a PR (for example the person is not a reviewer there), Then that PR is not merge-ready ("Waiting for: Rikai.Thoan") unless `bitbucketPr.mergeReady.requiredOnlyWhenReviewer` is true (default false; ASSUMPTION Q-68: always required).
- Given the setting contains a name that never matches any account seen in the last N polls, Then a one-time notice says "Required approver 'Rikai.Thoan' not found in any tracked PR; use the nickname or account id" with a command to pick from known participants (Could).
- Given the setting holds only names (no secrets), Then it may appear in settings sync; names are rendered as plain text everywhere (NFR-D3).
- Given the extension is published, Then the shipped default must not embed a personal name (OPEN: Q-65: default may be `[]`, in which case the user's own settings carry "Rikai.Thoan"; the developer's in-flight default `["Rikai.Thoan"]` is accepted for the local build only).
- Given a pure function `isMergeReady(participants, author, config)`, Then it is unit-tested with fixtures for: required only, others only, both, required un-approved, author self-approval ignored, duplicate accounts, case differences, unknown state.

### US-083 Conflict detection: yellow dot on a conflicted PR I authored (Must; gated on spike S14)
As an author, I want to see when my PR has a merge conflict, so that I rebase or merge the target before reviewers waste time.
- Given an authored OPEN PR, When its conflict state is refreshed, Then the extension calls `GET /repositories/{ws}/{repo}/pullrequests/{id}/conflicts` (read scope `read:pullrequest:bitbucket`), follows the redirect only to `api.bitbucket.org` (NFR-S3), and treats a non-empty `values` (file conflict objects `{path, scenario, message}`) as `conflicted`, an empty `values` as `clean`; the exact semantics are `UNVERIFIED:` until S14 (including whether a pending/computing state exists).
- Given `conflicted`, Then the PR shows a yellow dot with tooltip "Yellow dot - merge conflict in N file(s)" (N capped at the first page; file paths listed only as plain text in the tooltip, max 5).
- Given the PR is conflicted and also has all approvals, Then the dot is yellow, not green (conflict overrides green).
- Given the conflicts endpoint answers 404/403/5xx/timeout or an unexpected shape, Then the state is `unknown` (no yellow, no green), logged as a status code only, and the feature is not retried more often than the normal interval; given 429, US-008 applies.
- Given the old approach (diffstat with the `merge` parameter and statuses like "merge conflict") Then it is NOT used: the `merge` parameter is announced for removal (date per Atlassian notice, `UNVERIFIED:` not independently confirmed; reported as 2026-09-04) and the documented diffstat `status` enum is only added/removed/modified/renamed.
- Given no endpoint gives a clean answer (S14 fails), Then fallback = no conflict dot and a single status note "Conflict detection unavailable"; the extension never guesses from `updated_on` or from POSTing to `/merge`.
- Given reviewer PRs (I am not author), Then no conflict dot (the conflict is the author's problem; OPEN: Q-69).

### US-084 Freshness and request cost of conflict and approval state (Must)
- Given authored OPEN PRs, When the interval `bitbucketPr.mergeReady.refreshMinutes` (default 10, min 2; shared by conflict and participants refresh, ASSUMPTION Q-70) has passed, Then per PR: one `GET .../pullrequests/{id}` (participants) and one `GET .../pullrequests/{id}/conflicts` are issued, sequentially, through the governor (US-052) with lower priority than authored/hot/comments; worst case 2 x authored PRs x (60 / minutes) requests per hour (5 PRs at 10 min = 60/h).
- Given a conflict can appear when the destination branch moves without any change to my PR (PR `updated_on` unchanged, `UNVERIFIED:`), Then the interval refresh is the only reliable trigger; the change-hint (`updated_on`/`comment_count` change), view reveal, window focus after 5 min and manual refresh also trigger a refresh (same rules as US-075).
- Given the PR is already red or already known conflicted, Then the participants fetch may be skipped that cycle (the dot cannot change to green) - optimization, optional.
- Given the cap of 30 PRs per manual refresh (US-075), Then it applies to the sum of reviewer and authored PRs; the rest continue on the next tick.
- Given request failures, Then last known state is kept for up to 3x the interval, then `unknown`.
- Given sign-out, pause, or `statusDots.enabled` false, Then all of this stops; logs contain counts only.

### US-085 Changes requested and approval resets affect merge-ready (Should)
- Given a PR I authored, And any participant has `state` = `changes_requested`, Then green is blocked (no green) and the dot is none unless red/yellow applies; tooltip line "Changes requested by <name>" (OPEN: Q-71; default blocks, mirroring the Bitbucket branch restriction kind `require_no_changes_requested`).
- Given Bitbucket resets approvals when the source branch changes (branch restriction kinds `reset_pullrequest_approvals_on_change` / `smart_reset_pullrequest_approvals`, and `reset_pullrequest_changes_requested_on_change`), When new commits are pushed, Then `approved` flags become false as reported by Bitbucket and green disappears at the next refresh; the extension never remembers an earlier approval itself and never compares commit hashes (Q-60).
- Given approvals are NOT reset by the repository settings, Then an approval given before later commits still counts as approved (the extension follows Bitbucket; the tooltip does not claim the approval covers the latest commit).
- Given reports that REST output can lag behind the UI when reset-on-change is active (Atlassian issue BCLOUD-13446 title: "PR's approval UI is not properly updated via REST API while using 'Reset approvals' feature", `UNVERIFIED:` status and scope), Then the manual refresh button is the documented remedy and S14 checks it.

### US-086 Respect branch restrictions and build status (Could; gated on spike S15)
- Given the setting `bitbucketPr.mergeReady.respectBranchRules` (default false), When true, Then for the destination branch the extension reads the repository's branch restrictions (cached 24 h, identifiers only, scope probably `read:repository:bitbucket`, admin-only visibility `UNVERIFIED:`) and requires: the configured minimum approvals if `require_approvals_to_merge`, no change requests if `require_no_changes_requested`, successful builds if `require_passing_builds_to_merge` (build state from the PR statuses endpoint, `UNVERIFIED:` shape), all tasks/comments resolved if `require_tasks_to_be_completed` / `require_all_comments_resolved`.
- Given the restrictions cannot be read (403: non-admin), Then the feature degrades to the simple rule of US-081 with a one-time note.
- Given default false, Then merge-ready means only "required approvers + N others, no conflict, no change request".

### US-087 Notify on merge-ready and merge from the editor (Could / Won't)
UPDATE 2026-12-01 (clarification): the toast below is PROMOTED to Must and fully specified in US-091 (de-duplication per PR + approver set, no spam on first run, re-arm rules). Only the "Won't: Merge button" part of this story remains in force.
- SUPERSEDED by US-091 (was Could): Given a PR I authored transitions into merge-ready, When the poll detects it, Then ONE aggregated toast (US-015 rules, never repeated for the same transition) says "PR #12 is ready to merge" with actions "Show" and "Open in Bitbucket"; gated by `bitbucketPr.notifications`.
- Won't (this iteration): a Merge button. It needs a write scope (`write:pullrequest:bitbucket`, merge endpoint also returns 409/555 and may queue with 202 per swagger), explicit confirmation and merge-strategy choice; belongs to US-045 (Phase 2+). The dot is the notification; the user merges in Bitbucket via "Open in Bitbucket" (US-014).
- OPEN: Q-72 whether a toast or merge button is wanted.

### Configurable merge-ready rule (clarification 2026-12-01; stories US-088..US-092)

User words (verbatim): "I mean I can setting the number of approvals and who must be in the approval to notify me that the PR can be merged". Intent: I decide how many approvals make my PR mergeable and who has to be among the approvers; the extension tells me the moment a PR of mine satisfies that rule. Purely local evaluation of data the poller already fetches (US-075/US-084); nothing is written to Bitbucket, nothing is merged.
Glossary additions: **rule** = `{minApprovals, requiredApprovers}`; **effective rule** = the rule after per-repo resolution (US-089); **counted approvers** = distinct non-author accounts with an approval (`approved` true or `state` `approved`, US-075 reading rules); **approver set** = the set of counted-approver uuids at the moment a PR becomes merge-ready (used for notification de-duplication); **baseline pass** = the first evaluation after install, sign-in, or a rule change (US-091).

### US-088 Merge-ready rule: total approvals plus required approvers (Must)
As an author, I want to set how many approvals I need and who must be among them, so that "ready to merge" matches my team's real rule.
- Given the setting `bitbucketPr.mergeReady.minApprovals` (integer, default 2, minimum 0, user scope), Then it is the TOTAL number of distinct approvers needed, counted over counted approvers: the author is never counted (self-approval ignored), required approvers ARE counted (so "Rikai.Thoan + one other" is `minApprovals` 2 with that one required name; the old fixed rule maps to the defaults).
- Given the setting `bitbucketPr.mergeReady.requiredApprovers` (string array, default `["Rikai.Thoan"]` for the local build, ASSUMPTION Q-65; user scope; matching rules of US-082), Then EVERY listed person must have approved (all-of semantics, ASSUMPTION Q-76); one missing required approver means not merge-ready regardless of the count.
- Given the effective rule R and an authored OPEN PR, When `isMergeReady` is evaluated, Then it is true only if: every required approver is among counted approvers AND the number of counted approvers >= `minApprovals` AND the existing blockers of US-081/US-085 are absent (no conflict, no unread comment, no change request, not a draft).
- Edge table (all pure-function fixtures):

| minApprovals | requiredApprovers | Result |
|--------------|-------------------|--------|
| 2 | [Rikai.Thoan] | Rikai + any one other approved: ready; Rikai only: waiting for 1 more; two others without Rikai: waiting for Rikai |
| 1 | [] | any single non-author approval: ready |
| 0 | [A] | only A must approve (count irrelevant): ready when A approved |
| 0 | [] | rule has no condition: never ready (treated as disabled, one-time log line; US-081) |
| 2 | [A, B, C] | effective minimum is 3 (all required must approve); no error; the guided command warns (US-090) |
| 3 | [A] | A + two others |

- Given a required approver is the author of this PR (for example I am Rikai.Thoan myself), Then that name is skipped for this PR (an author cannot approve own PR, `UNVERIFIED:` per 05 section 8.2) and `minApprovals` still applies to the others (ASSUMPTION Q-84).
- Given the same person matches two entries or appears twice in `participants`, Then they are counted once (dedupe by `uuid`).
- Given a participant has `state` `changes_requested` (approval flag false) Then they are not a counted approver; the change-request block of US-085 applies.
- Given the PR is not merge-ready, Then the tooltip states progress and what is missing, as plain text, for example "Approvals 1 of 2; waiting for Rikai.Thoan" or "Approvals 1 of 2; needs 1 more"; given merge-ready, "Green dot - ready to merge: 2 of 2 approvals (Rikai.Thoan, Linh Tran). Based on approvals and conflicts only".
- Given the value is invalid (not an integer, negative, above 20, not a number), Then the default 2 is used and a one-time warning names the setting; given `requiredApprovers` has non-string or empty-string entries, Then those entries are ignored with a one-time warning.
- Given I change either setting, Then dots and tooltips recompute from the already fetched participants without a reload and without extra requests (US-084 costs unchanged).
- Given `bitbucketPr.mergeReady.enabled` is false, Then nothing here is evaluated (US-081).
- Given logs, Then only the rule shape (counts) is logged, never names (NFR-S4/NFR-D6 style).

### US-089 Per-repository overrides of the rule (Should)
As an author working across repos with different policies, I want a different approval count or required approver per repo, so that one global rule does not misreport the others.
- Given the setting `bitbucketPr.mergeReady.rules` (array of `{repo, minApprovals?, requiredApprovers?}`, default `[]`, user scope), When a PR's destination repo `workspace/repo_slug` is evaluated, Then the FIRST entry (array order, ASSUMPTION Q-80) whose `repo` glob matches supplies the effective rule; no match means the global rule.
- Given the glob, Then it matches the full name `workspace/repo_slug` case-insensitively with `*` as the only wildcard (`acme/*` = a whole workspace, `acme/web-*`, exact `acme/api`); no regex, no `**` (ASSUMPTION Q-80). This is the per-workspace mechanism too (`workspace/*`).
- Given an entry omits `minApprovals` or `requiredApprovers`, Then that field is inherited from the global setting; given `requiredApprovers` is present and `[]`, Then it means "nobody required in this repo" (replaces, never merges with, the global list).
- Given an entry is malformed (missing/empty `repo`, wrong types, invalid number), Then only that entry is skipped with a one-time warning naming its index; other entries and the global rule still work.
- Given the PR is a fork PR or lives in a repo reached via any discovery source (US-053), Then the destination repo (`destination.repository.full_name`) is used, same key as everywhere else.
- Given a rule applies, Then the tooltip's last line names its origin ("Rule: global" or "Rule: acme/* (override)") so a surprising dot is explainable.
- Given the setting is changed in workspace-level settings (for example a team `.vscode/settings.json`), Then it is ignored and a one-time note explains that rules are read from user settings only (ASSUMPTION Q-81, same trust reasoning as US-082 and NFR-D5).
- Given a pure function `resolveMergeReadyRule(repoFullName, config)`, Then it is unit-tested: no match, first-match order, inherited fields, explicit empty required list, case differences, `*` placement, malformed entries, workspace-wide glob.

### US-090 Guided command "Configure Merge-Ready Rules" (Should)
As a developer, I want a guided way to set the rule, so that I do not hand-edit JSON for a required name or glob.
- Given I run the command (palette title "Bitbucket PR: Configure Merge-Ready Rules"; ID by convention `bitbucket-pr.mergeReady.configure`, developer confirms the exact ID), Then a QuickPick asks what to edit: "Global rule", "Add or edit a repository override", "Remove an override", "Show current rules".
- Given "Global rule", Then an input box asks for the number of approvals (prefilled with the current value, validated: integer 0..20, inline error text), then a multi-select QuickPick of required approvers offers (a) people seen as participants in tracked PRs (display name plus nickname, plain text, stable id kept for the match) and (b) "Enter a name or id manually..." (US-082 matching), with currently configured names pre-checked.
- Given the chosen number is lower than the number of required approvers, Then a warning line says "All N required approvers must approve, so the effective minimum is N" and the user may still continue.
- Given "Add or edit a repository override", Then the user picks a repo (known repos from tracked PRs, or type a glob; validated non-empty, `*` only), then the same two questions, each with "Inherit global" as an option.
- Given any change, Then before writing, a confirmation shows the resulting JSON-equivalent summary ("Global: 2 approvals, required: Rikai.Thoan. acme/*: 1 approval, required: nobody") with "Save" and "Cancel"; nothing is written on cancel (human in the loop, nothing silently changes settings).
- Given Save, Then values are written to USER settings (`ConfigurationTarget.Global`) only, never workspace settings, and the tree refreshes at once (US-088).
- Given the user has not fetched any PRs yet, Then the manual entry path still works.
- Given Escape at any step, Then nothing is written.
- Given the command appears in the Command Palette and in the title-bar overflow menu of the view (ASSUMPTION), Then it works signed out as well (it only edits settings).
- Test notes: the flow is a thin UI adapter over pure `validateRule`/`mergeRules`/`summarizeRules` functions; the manifest test asserts the command and that it is not contributed to workspace-scope settings.

### US-091 One-time toast when a PR becomes merge-ready (Must)
As an author, I want to be told once when my PR can be merged, so that I merge promptly without watching the tree.
- Given an authored PR whose evaluation changes from not-merge-ready (known state) to merge-ready under its effective rule, When the poll or refresh detects it, Then ONE toast per poll cycle is shown (several PRs are aggregated, US-015 style): "PR #12 is ready to merge" or "3 pull requests are ready to merge", with actions "Show" (focus the PR in the view) and "Open in Bitbucket" (single PR only, US-014); there is no Merge button (US-087 Won't).
- Given de-duplication, Then a notified key is `workspace/repo#id` plus the sorted approver set (uuids) at the moment of the transition, stored in `globalState` (identifiers only, versioned, pruned with the PR by US-030 rules); a toast is never shown twice for the same key, even if the PR leaves and re-enters merge-ready (for example conflict fixed, a comment read) with the same approver set.
- Given the approver set differs (someone else approved or an approval was withdrawn and replaced) when the PR re-enters merge-ready, Then it counts as a new transition and a new toast is allowed (ASSUMPTION Q-78: re-arm by changed approver set only).
- Given the first evaluation after install, sign-in, enabling `mergeReady.enabled`, or a change of the rule settings (baseline pass), Then PRs that are ALREADY merge-ready are recorded as notified silently (green dot only, no toast): no spam at first run (ASSUMPTION Q-79: also after a rule change).
- Given a PR is first tracked after the baseline and its first known evaluation is already merge-ready (for example approved in the browser before the extension saw it), Then it is recorded silently (only an observed not-ready -> ready change notifies).
- Given a state of `unknown` (fetch failed, US-075/US-084) followed by merge-ready, Then it notifies only if the last KNOWN state was not-ready and the key was not notified before; `unknown` itself never notifies and never clears a notified key.
- Given a blocker appears (conflict, unread comment, change request) while the approvals are complete, Then the PR is not merge-ready and no toast is shown; when the blocker clears it follows the de-duplication rules above (no second toast for the same approver set).
- Given the PR is closed (merged/declined) or leaves the tree, Then its notified keys are pruned with it.
- Given `bitbucketPr.notifications` is `off`, Then no toast (dot only); for `all`, `prsOnly`, `commentsOnly` the merge-ready toast is shown (it is neither a new PR nor a new comment; ASSUMPTION Q-82, a dedicated toggle is a later option). The toast is not suppressed by the view being focused (rare, actionable), but the dedup key is stored in every case.
- Given the toast text, Then it contains PR number and title only as plain text (NFR-S5), never comment content, and logs record counts only.
- Given the transition logic, Then it is a pure function `detectMergeReadyTransitions(previousState, currentState, notifiedKeys, baseline)` returning the PRs to notify and the new keys, unit-tested with fake data: first run, same set, changed set, unknown in between, blocker toggling, rule change, closed PR pruned.

### US-092 Deprecate `minOtherApprovals` and migrate (Must)
As a developer who already set the earlier option, I want it to keep working for a while, so that nothing silently changes meaning.
- Given the manifest, Then `bitbucketPr.mergeReady.minOtherApprovals` stays declared with a `deprecationMessage` pointing to `minApprovals`, no longer shown as the primary option, and its default value is removed (no default means "not set by the user").
- Given the user has set `minOtherApprovals` (user settings value present) and has NOT set `minApprovals`, Then the effective `minApprovals` = `minOtherApprovals` + number of distinct required approvers (the old rule was "all required plus N others"; with the old defaults this equals 2), and a one-time notice offers "Migrate to minApprovals" (writes the computed number to user settings and clears the deprecated key after confirmation) or "Dismiss".
- Given the user has set `minApprovals`, Then `minOtherApprovals` is ignored entirely (no conflicting rules, no merging), and a one-time log line says so.
- Given neither is set, Then the defaults of US-088 apply (2 total, required `["Rikai.Thoan"]`).
- Given the extension is still a local build with no published release (ASSUMPTION Q-83), Then the developer may omit the migration notice and keep only the deprecation declaration plus the fallback read; removal of the key is planned for the first release after publishing (one release of grace).
- Given tests, Then fixtures cover: only old set, only new set, both set, neither, old set with an empty required list (effective = N), and the manifest test asserts the `deprecationMessage`.

### US-071..079 test notes for `senior-dev`
- Pure unit tests: `computeDotState` truth table (role author/reviewer; isNew; unread 0/n; review state approved/changesRequested/none/unknown; draft; non-OPEN), precedence, author-never-green, unknown-never-green; `deriveMyReviewState(participants, myUuid)` with fixtures: absent entry, `approved` true with `state` null, `state` changes_requested, disagreeing fields, REVIEWER vs PARTICIPANT, missing `participants` key.
- Freshness tests with fake timers: refresh interval, change-hint refresh, focus refresh debounce, manual refresh cap, failure keeps last state for 3x then `unknown`, governor priority and budget.
- Tree tests: tooltip first line text per state, `accessibilityInformation.label`, dot coexists with link icon and draft state; hostile PR title/author names rendered as plain text in the tooltip.
- Manifest tests: settings `bitbucketPr.statusDots.enabled|style|reviewRefreshMinutes`, `bitbucketPr.badge.mode`, `bitbucketPr.mergeReady.*` (below), color contributions `bitbucketPr.statusDot.*`.
- US-080..087: extend the `computeDotState` truth table with `conflictState` (clean/conflicted/unknown) and `mergeReady` (true/false/unknown): conflict beats green; red beats both; unknown never green or yellow-conflict; reviewer PR with conflict has no conflict dot; draft authored PR never green. `isMergeReady` fixtures as in US-082. `conflicts` endpoint tests with mocked HTTP: 302 redirect to the same host followed, redirect to another host refused, empty values, N values, 404, 429, malformed body. Hostile display names (`[x](command:...)`) are inert in tooltips.
- US-088..092: `isMergeReady(participants, author, effectiveRule)` edge table of US-088 (including author as required approver, duplicate accounts, `changes_requested`, `unknown`); `resolveMergeReadyRule` fixtures of US-089; settings parsing in `config/parse.ts` (invalid number, empty-string names, malformed `rules` entries skipped individually, workspace-scope values ignored); `detectMergeReadyTransitions` fixtures of US-091 (first run silent, no repeat for the same approver set, new toast for a changed set, `unknown` in between, rule change baseline, pruning); `minOtherApprovals` migration table of US-092. Manifest test: `minApprovals` (default 2), `requiredApprovers`, `rules` (array schema), deprecated `minOtherApprovals` with `deprecationMessage`, the configure command.

---

## E4 - Connect to the Claude Code session

Rationale: see [01-vision](01-vision.md) section 9. All launches are user-triggered.

### US-020 Manually link a PR to a session (Must)
As a developer, I want to tell the extension which Claude Code session made a PR, so that I can resume it later.
- Given a PR node, When I choose "Link Claude Code session...", Then I can (a) paste a session UUID, or (b) pick from sessions found for this workspace (US-025, if available), and also confirm the working directory (default: workspace folder).
- UPDATE 2026-11-30: the picker UX (button, QuickPick, ranking, manual fallback, linked-session display, unlink) is specified in US-064..US-070; this story keeps the storage format and UUID validation rules.
- Given a link is saved, Then it is stored in the extension's `globalState` keyed by `workspace/repo_slug#prId` with `{sessionId, cwd, linkedAt, source:"manual"}` and a linked icon appears on the PR node.
- UPDATE 2026-12-03: a third `source` value `"created"` is written by the new-session flow (US-110/US-111); it behaves like `manual` for precedence over `description` links and for replace/unlink.
- Given an invalid UUID, Then the input is rejected with a message (Claude Code session IDs are UUIDs; `--session-id` requires a valid UUID).
- Given I choose "Unlink", Then the entry is removed.

### US-021 Auto-detect the session from the PR description (Must)
As a developer, I want a marker in the PR to be enough, so that linking needs no manual step.
- Given a PR description contains a line matching `Claude-Session: <uuid>` (optionally `Claude-Cwd: <path>`), When the PR is polled, Then a link is created with `source:"description"` unless a manual link already exists (manual wins).
- Given the description changes or the marker is removed, Then a `source:"description"` link is updated/removed accordingly.
- Given no marker, Then the PR shows "No session linked" and the "Link..." action.
- ASSUMPTION: the marker format and how it gets there (CLAUDE.md instruction or hook so Claude Code writes it when creating the PR) are documented for the user in the README by the developer (Q-06). The extension itself does NOT edit PR descriptions in the MVP (read-only).

### US-022 Open the linked session in a terminal (Must)
As a developer, I want one click to get back into the session, so that I can fix comments with the original context.
- Given a PR with a link, When I choose "Open Claude session" (PR or comment node, or toast action), Then an integrated terminal named `Claude: PR #<id>` opens with cwd = link.cwd and runs `claude --resume <sessionId>` (binary path from `bitbucketPr.claude.command`, default `claude`).
- Given the directory does not exist, Then a message offers "Pick directory" or "Use current workspace".
- Given the `claude` executable is not found, Then a message explains how to install it or set `bitbucketPr.claude.command`, and nothing else happens.
- Given the terminal already exists for that PR, Then it is revealed instead of creating a duplicate.
- Given the session ID no longer exists (Claude reports it cannot resume), Then the user sees the terminal output; the extension additionally offers "Start new session with comments" (US-024) via a notification only if it can detect failure; otherwise documented as a manual step (OPEN: Q-09).
- Safety: the extension never passes `--dangerously-skip-permissions` or any permission-bypass flag; permission mode is whatever the user's Claude config is.
- UPDATE 2026-12-01: the open target can also be a Claude Code editor tab (setting `bitbucketPr.claude.openTarget`, US-096). The "attach comments and send" flow (US-096) reuses this story's resume, cwd, missing-directory and missing-binary handling unchanged; plain "Open Claude session" keeps the behavior above.
- UPDATE 2026-12-03: the clause "Given the session ID no longer exists ... offers 'Start new session with comments' ... only if it can detect failure" is SUPERSEDED by US-112: before resuming, a bounded local check looks for the session file, and when it is not found the user gets an explicit choice that includes "Start a new Claude session for this PR" (US-105). Also, the design rule "no linked session = always terminal" (docs/design/claude-extension-integration.md, decision 4) changes: a NEW session (not "continue latest") may open in the Claude Code tab per `openIn` (US-105, US-111); `claude --continue` stays terminal-only.

### US-023 Seed the unresolved comments as a prompt (Must)
- Given a PR with unresolved comments, When I open the session, Then the extension builds a prompt: header line (PR title, URL, branch), then each unresolved thread as `[file:line] author: text` plus replies, ordered by file then line, with general comments last.
- Given setting `bitbucketPr.claude.seedMode`: `terminalText` (default: text is typed into the terminal input without Enter, so I review and press Enter), `argument` (passed as the positional prompt argument of `claude`), `clipboard` (copied, terminal only resumes), `none`.
- Given the prompt exceeds a size cap (default 20,000 chars), Then it is truncated at thread boundaries with a note "N more threads omitted; see <PR URL>".
- Given I open from a single comment node, Then only that thread is seeded.
- Given comment text contains shell metacharacters or newlines, Then it is never interpolated into a shell command line unescaped (use the terminal's `sendText` of plain input or `argument` mode with proper quoting/`shellArgs`); verify in tests (see 05 security).
- Privacy: PR comment text is sent to Claude Code only because the user launched it; document this.
- UPDATE 2026-12-01: when the user launches through "Send attached comments to Claude" (US-096), the seeded set is ONLY the attached threads and the prompt format/cap are those of US-097 (grouped by file, numbered, safety preamble); this story's "all unresolved threads" format applies to plain "Open Claude session" and to the nothing-attached fallback of US-098. The size cap, `seedMaxChars`, truncation at thread boundaries, shell-safety and privacy rules of this story still apply to both.

### US-024 Fallback when there is no linked session (Should)
- Given a PR with no link, When I choose "Open Claude (continue)", Then I can pick a directory (default: a git worktree/checkout whose branch equals the PR source branch, else workspace folder) and the terminal runs `claude --continue` there, with the same seeding rules.
- Given I choose "Start new Claude session with comments", Then `claude` is started in the chosen directory with the seeded prompt (new session; the user may link it afterwards).
- Given the PR source branch is not checked out anywhere, Then the extension does not run any git command in the MVP; it only shows a message naming the branch the user should check out first (OPEN: Q-12).
- UPDATE 2026-12-01: "Start new Claude session with comments" is also offered by the send-attached flow when the PR has no linked session (US-098); in that flow "comments" means the attached threads (US-097 format), not all unresolved ones.
- UPDATE 2026-12-03 (SUPERSEDES the second bullet, "Start new Claude session with comments"): starting a new session is now the first-class feature US-105..US-118 (folder resolution US-108, branch check US-109, seeding US-107, auto-link US-110/111). This story keeps only "Open Claude (continue)" (`claude --continue`, terminal only) as a Should. The "no git command in the MVP" bullet is refined by US-109: the branch check reads Git state (read-only) and never checks out without explicit confirmation.

### US-025 Discover candidate sessions locally (Could)
- Given Claude Code stores sessions under `~/.claude/projects/<encoded-cwd>/<session-id>.jsonl` (observed on Claude Code 2.1.318; not a documented public contract), When I choose "Link Claude Code session...", Then the extension may list sessions for the chosen directory ordered by last modified, showing id and (if cheaply available) first user message, so I can pick one.
- Given the store is missing or format unrecognised, Then the feature degrades silently to manual UUID entry.
- Never read or transmit session contents beyond the first-message preview; nothing leaves the machine.
- OPEN: Q-07 (reliability / whether to ship at all).
- UPDATE 2026-11-30: promoted to Must and expanded by US-064..US-070 (user request "Add a link to claude button. Open all claude session for selecting easily"). Build US-065 instead of this story; Q-07 is answered by ASSUMPTION Q-42.

### US-026 Show which comments are unaddressed since the last session activity (Could)
- Given a link and session file modification time M, When a comment is newer than M, Then the PR node shows "N comments after session" to prioritise what to open.

### Session picker (added 2026-11-30)

User request (verbatim): "Add a link to claude button. Open all claude session for selecting easily". Intent: every PR in the sidebar has a "Link to Claude session" button that opens a QuickPick of all local Claude Code sessions, so the user picks the session that created the PR instead of pasting a UUID. Linking is purely local (`globalState`); nothing is written to Bitbucket.
Session store facts (observed locally on this machine, not a documented contract; ASSUMPTION Q-42): `<claudeConfigDir>/projects/<encoded-cwd>/<session-id>.jsonl`, where `claudeConfigDir` = `$CLAUDE_CONFIG_DIR` or `~/.claude`. Entries carry a `gitBranch` field (present in session files observed) and some files contain title-like entries (`ai-title` / `summary` / `custom-title` types, `UNVERIFIED:` exact names). Sub-agent transcripts live in nested `<session-id>/subagents/agent-*.jsonl` and are NOT sessions: only top-level `<encoded-cwd>/<uuid>.jsonl` files count.
Glossary: **session entry** = `{sessionId, cwd, title, gitBranch, lastModified}` derived locally; **picker** = the QuickPick below.

### US-064 "Link to Claude session" button on every PR node (Must)
As a developer, I want a visible button on each PR in the sidebar, so that linking the PR to its Claude session is one click away.
- Given the tree is shown, When I hover a PR node, Then an inline action (codicon `link`, tooltip "Link to Claude session") appears, and the same command is in the PR context menu; the command ID is `bitbucket-pr.claude.linkSession` and it receives the PR node.
- Given the PR already has a link, Then the inline icon changes to `edit`/"Change Claude session" and the context menu adds "Unlink Claude session" (US-069).
- Given I run the command from the Command Palette (no node), Then I am first asked to pick a PR (QuickPick of tracked PRs) and then continue with US-065.
- Given a comment node, Then the button is not shown (link is per PR).
- Given I am signed out or the PR list is empty, Then there is nothing to click (no PR nodes); the command from the palette shows "No pull requests loaded".

### US-065 List all local Claude Code sessions in a QuickPick (Must)
As a developer, I want to see all my Claude Code sessions in one list, so that I can recognise the right one without knowing its ID.
- Given I clicked the button, When the picker opens, Then it appears immediately with a loading indicator (`busy`) and fills as the scan completes (never blocks the UI thread or the extension host for more than one frame at a time).
- Given sessions exist under `<claudeConfigDir>/projects/*/*.jsonl`, Then each is one item: `label` = title, `description` = relative age ("3 h ago") and branch, `detail` = project directory (decoded cwd, with home shortened to `~`) and short session id (first 8 chars).
- Title rule (ASSUMPTION Q-42): explicit/custom title if present, else the title/summary entry, else the first user message truncated to 80 chars single line, else "(untitled session)". Only this single title string is ever surfaced; no message bodies, no tool output, no code.
- Given a session file is under the nested `subagents/` folder or its name is not a UUID, Then it is ignored.
- Given `$CLAUDE_CONFIG_DIR` is set, Then it is used instead of `~/.claude`; given the optional setting `bitbucketPr.claude.sessionsDir` is set (default empty), Then it overrides both (ASSUMPTION Q-43).
- Given the list is longer than `bitbucketPr.claude.maxSessionsListed` (default 200, ASSUMPTION), Then the most recently modified N are listed and a final non-selectable separator says "Showing 200 of N; type to filter or enter an ID".
- Given the picker is open and I press Escape, Then nothing is changed and the scan is cancelled.
- Given Remote/SSH/WSL/devcontainer (Q-26), Then the scan runs where the extension host runs (same machine as the terminal and `claude`); no special handling.

### US-066 Ranking, grouping and filtering (Must)
As a developer, I want the most likely session at the top, so that I rarely need to scroll or search.
- Given the PR source branch name B, When sessions are ranked, Then the order is: (1) sessions whose recorded `gitBranch` equals B exactly (group separator "Matches branch B"), (2) sessions whose cwd equals or is inside a current workspace folder ("This workspace"), (3) all others ("Other sessions"); inside each group sort by `lastModified` descending. A session in several groups appears once, in the highest group.
- Given a session's branch cannot be determined (no `gitBranch` in the bounded read, US-070), Then it is simply not in group 1.
- Given I type in the picker, Then the filter matches title, branch, directory and session id (VS Code QuickPick `matchOnDescription` and `matchOnDetail`), and group order is preserved by the built-in filtering.
- Given the typed text is a full UUID that is not in the list, Then a top item "Use session id <uuid>" is offered (US-068).
- Given exactly one session matches branch B, Then it is pre-highlighted (active item) but NOT auto-selected (human in the loop).
- Given the PR source branch is unknown, Then group 1 is skipped silently.

### US-067 Save the link, and optionally link and open (Must; "Link and open" is Should)
As a developer, I want selecting a session to save the link, so that "Open Claude session" works afterwards.
- Given I select a session item, When I confirm (Enter), Then the link is saved per US-020 as `{sessionId, cwd, linkedAt, source:"manual"}` with `cwd` = the session's decoded working directory when that directory exists, else the workspace folder (and a one-line info message says so), the PR node shows the linked state immediately (US-069), and nothing else happens.
- Given the item has a secondary button "Link and open" (QuickPick item button, codicon `terminal`), When I click it, Then the link is saved and then US-022 runs for this PR (terminal, `claude --resume <id>`, seeding per US-023). (Should)
- Given the PR already had a link (manual or description), When I pick a different session, Then it is replaced with `source:"manual"` after one confirmation ("Replace linked session abc12345?"), and manual wins over description links (US-021).
- Given I pick the session that is already linked, Then the picker marks it with a check (`$(check)` prefix and description "linked") and selecting it is a no-op with a message.
- Given the cwd encoded in the folder name is ambiguous (Claude encodes path separators as `-`), Then the decoded value is a hint only; the authoritative cwd is the `cwd` field read from the session file head when available (US-070), else the decoded guess, and US-022's missing-directory handling still applies.
- Nothing is sent to Bitbucket, and no Claude process is started unless "Link and open" is clicked.

### US-068 Manual ID fallback (Must)
As a developer, I want to still paste an ID, so that I can link a session the scan cannot see (other machine, other config dir, scan failed).
- Given the picker is open, Then the last fixed item is "$(edit) Enter a session ID manually..." (always present, also when the list is empty or the scan failed).
- Given I choose it (or accept the "Use session id" item from US-066), Then an input box asks for a UUID, validated with the same rule as US-020 (case-insensitive UUID; reject others with a message), and the optional working directory prompt defaults to the workspace folder.
- Given the ID is valid but not found locally, Then it is saved anyway with a warning note "Not found on this machine; resume may fail" (the session may live on another machine; US-022 terminal output shows the real outcome).
- Given the clipboard contains a UUID, Then the input box is pre-filled with it (read only on this explicit action; ASSUMPTION Q-44).

### US-069 Show the linked session on the PR node, and unlink (Must)
- Given a PR with a link, Then the PR node shows a `link` icon and its tooltip lists: session title (if resolvable locally, else short id), short id, cwd, source (manual / description), linked time. The description text is not extended (keeps the tree compact).
- Given a PR with no link, Then the tooltip says "No Claude session linked".
- Given I run "Unlink Claude session" (context menu, or the picker's top item "Unlink" shown only when linked), Then the entry is removed after no confirmation (cheap, reversible by re-linking) for manual links; for a `description` link the command explains it will re-appear from the PR description and offers "Link a different session" instead (manual wins).
- Given the linked session file can no longer be found locally (deleted/pruned), Then the node shows a `warning` badge variant and the tooltip says "Linked session not found on this machine"; the link is kept, not deleted. UPDATE 2026-12-03: for a `created` link younger than 24 h the tooltip says "Session not started yet (no prompt submitted)" instead (US-110), and the stale-link choice of US-112 (including "Start a new Claude session") is offered on open/send.
- Given I restart VS Code, Then links persist (US-030).

### US-070 Privacy, performance and failure handling of the session scan (Must)
As a developer, I want the scan to be safe and fast, so that it never leaks content or hangs on large session files.
Privacy
- Given the scan runs, Then session content never leaves the machine, is never logged (the output channel may log counts and durations only, never titles, paths or ids beyond a count), never sent to Bitbucket, any AI provider or telemetry, and is not persisted by the extension (only the saved link: id, cwd, linkedAt, source; titles are re-derived on demand; a cached title is Won't).
- Given the extension reads a session file, Then it is opened read-only; no file under the Claude config dir is ever created, modified or deleted by the extension.
- Given the workspace is untrusted (Workspace Trust), Then the picker still works (reads user-level files only) but `bitbucketPr.claude.sessionsDir` from workspace settings is ignored (machine/user scope only).
Performance
- Given session files can be tens or hundreds of MB, Then each file is read in a bounded way: at most the first 64 KB (title/first user message, `cwd`, `gitBranch`) and, for a title entry that is appended later, at most the last 64 KB; never `readFile` of the whole file, never a full JSON parse of the file (ASSUMPTION Q-45; limits are constants, not settings).
- Given N files, Then file stat + bounded reads run with limited concurrency (default 8) and are cancellable; target: 500 sessions listed in under 1 s on a warm disk cache (measured by the developer in the report; not a hard gate) and the first items shown within 300 ms.
- Given the picker was opened before, Then results may be cached in memory keyed by `path + mtime + size` for the VS Code session only (never persisted); the cache is invalidated by mtime/size change; the scan is not run automatically at startup or on poll ticks, only when the picker opens.
Failure modes
- Given the projects folder does not exist (Claude Code never ran, other config dir), Then the picker shows no session items and the info item "No local Claude sessions found in <dir>" plus the manual ID item (US-068) and "Open sessions folder setting" link; no error toast.
- Given a file is unreadable (permissions), empty, truncated, not JSON-lines, or a line is corrupt, Then that file is skipped or shown with title "(unreadable session)" if its name is a valid UUID; the scan never throws to the user; one aggregated log line "N files skipped" is allowed (no names).
- Given a session was created on another machine (synced home, no local file), Then it will not be listed; the manual ID path (US-068) is the documented way, and US-022 handles resume failure.
- Given a session's cwd no longer exists, Then it is still listed (description shows "(missing directory)") and can be linked; US-022 offers "Pick directory".
- Given the config dir contains thousands of project folders, Then directory listing is streamed/limited (cap 5,000 session files scanned, newest first by mtime, a note says when the cap is hit).
- Given the Claude storage layout changes and nothing is recognised, Then behavior equals "no sessions found" (silent degradation, Q-07), and manual ID entry keeps working.
- Given the scan is cancelled (picker closed), Then outstanding reads are abandoned and no state changes.

### US-064..070 test notes for `senior-dev`
- Pure, unit-testable functions: `decodeProjectDir`, `readSessionHead(file, limits)` (fixture files: normal, empty, corrupt line, huge 200 MB sparse file proving bounded read, no trailing newline, title entry at the end), `rankSessions(sessions, {branch, workspaceFolders})`, UUID validation.
- UI wiring via thin adapters (QuickPick, tree item, `globalState`); manifest test must assert the new command, menu `view/item/context` + `inline` entries for PR nodes only, and the setting `bitbucketPr.claude.sessionsDir` / `maxSessionsListed`.
- Security test: titles are rendered as plain text (no markdown/command links in `label`, `detail`, tooltips); a hostile title like `[x](command:...)` must be inert.

### Attach comments to Claude and fix them all at once (added 2026-12-01; stories US-093..US-104)

User request (verbatim): "Add Attach comment button into the claude session (allow multiple attachments to fix all at 1 time)". Intent: on a PR in the sidebar I mark the comment threads I want fixed ("Attach to Claude"), as many as I like; one PR-level action "Send attached comments to Claude" opens the PR's linked session with ONLY those comments in a single prompt, so Claude fixes them in one go. Everything is local: attachments live in the extension state, nothing is written to Bitbucket, and the prompt is never submitted for me.
Defaults being built in parallel by `senior-dev` (taken from the caller; each ambiguity is an OPEN item in 03, Q-87..Q-99): thread-level attach includes replies; PR-level "attach all unresolved" and "clear"; attachment count on the PR node; prompt grouped by file with path/line/author/link, numbered, with a preamble telling Claude not to push or resolve threads without asking; never auto-submitted; size cap with a visible truncation note; fall back to all-unresolved when nothing is attached (after a prompt); clipboard fallback when the open path cannot seed text; attachments persisted by comment ids, pruned when comments disappear, cleared after send (configurable).
Glossary: **attachment** = `{prKey, rootCommentId, attachedAt}` (a THREAD, identified by its root comment id; ids only, no text); **attached set** = the attachments of one PR that still exist; **batch** = the single prompt built from the attached set; **hand-over** = the moment the prompt has been placed into the terminal/tab/clipboard (the extension cannot observe whether the user submitted it). Conventions: command IDs below follow `bitbucket-pr.claude.*` by convention, the developer confirms the exact IDs and reports them.

### US-093 Attach or detach a thread from a comment node (Must)
As a developer, I want a button on each comment thread to attach it to Claude, so that I collect exactly the comments I want fixed.
- Given a thread node (inline or general, root comment), When I hover it, Then an inline action "Attach to Claude" appears (command `bitbucket-pr.claude.attachComment`, codicon chosen by the developer) and the same command is in its context menu; the commands receive the node.
- Given the thread is attached, Then the inline action becomes "Detach from Claude" (`bitbucket-pr.claude.detachComment`) and the node shows its attached state with TEXT, not color alone: the node description gets an "attached" suffix and the tooltip says "Attached to Claude (will be sent with N others)" plus a distinct icon/badge; `accessibilityInformation.label` includes "attached".
- Given a reply node (child of a thread), When I use attach on it, Then the whole parent thread is attached (a thread is the unit; Q-97). Per-reply attachment is Won't.
- Given thread-level attach, Then the thread's replies are included in the prompt at send time, including replies added after the attach (US-100).
- Given general (PR-level) comments and inline comments, Then both kinds can be attached (Q-89).
- Given I attach several threads one after another, Then each is added to the same attached set of that PR and nothing is sent or opened (attach is purely local, no terminal, no Claude start).
- Given the PR has no Claude session linked, Then attach still works (the link is only needed at send time, US-098).
- Given I attach a thread from a PR where I am the reviewer (not author), Then it works the same (Q-99); the extension does not restrict by role.
- Given a thread that is resolved, Then attach is allowed on that single thread only by explicit click (Q-88), and it is shown with its resolved state AND its attached state.
- Given the number of attachments on the PR already equals `bitbucketPr.claude.maxAttachedPerPr` (default 50, Q-93), When I attach one more, Then it is refused with a message naming the cap and the setting; nothing else changes.
- Given I am signed out or the node is not a comment thread (PR node, group node, error node), Then the attach actions are not shown.

### US-094 Attachment store: persistence, restart, pruning (Must)
As a developer, I want my attachments to survive restarts and clean themselves up, so that I never send stale or dead comments.
- Given an attachment is created, Then it is stored in `globalState` under the PR key `workspace/repo_slug#prId` as `{rootCommentId, attachedAt}` entries in a versioned schema (US-030 conventions, migration stub). Only ids and timestamps are stored: never comment text, author names, file paths or code (Q-94).
- Given I restart VS Code, Then attachments are unchanged and the PR node count is the same (comments are re-resolved from the next poll; until the first poll completes the stored count is shown).
- Given a poll shows a root comment is gone (`deleted: true`, or not returned by the comments fetch after a COMPLETE successful fetch), Then its attachment is removed at that poll; given a poll failed or was partial (paging cap, 429, network error), Then NOTHING is pruned (never prune on incomplete data).
- Given pruning removed at least one attachment, Then one non-modal info line is shown per poll ("1 attached comment was deleted on Bitbucket and detached"), aggregated, no repeat, and the log records a count only. (Should for the message, Must for the pruning.)
- Given the PR is merged, declined or leaves the tree (US-053), Then its attachments are pruned with the PR's state under the existing pruning rules of US-030 (closed > 14 days or not seen in 30 days), and immediately hidden from the UI when the PR leaves the tree.
- Given a PR key has zero attachments, Then no entry remains in `globalState` (no empty keys).
- Given two VS Code windows share the same `globalState`, Then last writer wins; the second window refreshes its counts when the state changes or at the next poll (ASSUMPTION Q-98; no locking).
- Given sign-out, Then attachments are kept (ids only; they are PR-scoped and are pruned once their PR disappears), and sign-in as another account simply never resolves them and prunes them by the rule above.
- Given a corrupt or unknown-version state value, Then it is reset with a log line and no crash (NFR-R2).
- Test notes: pure `attachmentStore` functions (add, remove, toggle, prune with complete/partial fetch, cap, serialization round trip, version migration).

### US-095 PR-level actions: attached count, attach all unresolved, clear (Must; "attach all unresolved" is Should)
As a developer, I want to see how many comments are queued and to fill or empty the queue in one click, so that "fix everything open" and "start over" are cheap.
- Given a PR with N >= 1 attachments, Then the PR node shows the count in text (description or tooltip, for example "3 attached") and the "Send attached comments to Claude" inline action (US-096) is visible; with N = 0 the count is not shown and the send action is still reachable from the context menu and palette (it then follows US-098).
- Given I choose "Attach all unresolved" on a PR node (command `bitbucket-pr.claude.attachAllUnresolved`), Then every UNRESOLVED, non-deleted root thread of that PR (inline and general) not yet attached is attached, up to the cap (US-093); the message states how many were added and how many were skipped because of the cap; resolved threads are NOT added by this action (Q-88).
- Given the PR has no unresolved threads, Then the action shows "No unresolved comments" and changes nothing.
- Given I choose "Clear attached comments" (`bitbucket-pr.claude.clearAttached`), Then all attachments of that PR are removed after NO confirmation when N <= 5 and after one confirmation ("Detach all N comments?") when N > 5 (cheap and reversible by re-attaching; the confirmation guards only bulk loss); the node returns to the non-attached state in the same refresh.
- Given the PR node tooltip, Then it adds one line "N comments attached to Claude" when N >= 1 (plain text; never comment content).
- Given the hide-resolved filter (US-017) is on, Then attached threads are never hidden by it: an attached thread that is resolved stays visible (dimmed + attached) so attachments are never invisible (Q-88).
- Given the attach actions run from the Command Palette without a node, Then a QuickPick of tracked PRs is shown first (same pattern as US-064).
- Given command and manifest, Then these actions are on PR nodes only (inline where space allows, otherwise context menu).

### US-096 Send attached comments to the linked Claude session (Must)
As a developer, I want one action that opens the PR's Claude session with all attached comments in one prompt, so that Claude fixes them together.
- Given a PR with a linked session (US-020/021) and N >= 1 attachments, When I click "Send attached comments to Claude" (command `bitbucket-pr.claude.sendAttached`; PR inline action, context menu, palette with PR pick), Then the extension builds ONE prompt from the attached set ONLY (US-097; no other comment, resolved-and-not-attached comment or general comment is included) and opens the linked session using the configured target.
- Given setting `bitbucketPr.claude.openTarget` (ASSUMPTION Q-96: `terminal` default = existing US-022 behavior, or `extensionTab`; the developer REUSES an existing setting if one already exists and records its real name), When `terminal`, Then the flow is US-022 (terminal `Claude: PR #<id>`, `claude --resume <sessionId>`, cwd from the link, reuse of an existing terminal) and the prompt is seeded per `bitbucketPr.claude.seedMode` (`terminalText` default: typed WITHOUT Enter; `argument`; `clipboard`; `none` is treated as `clipboard` for this action because sending nothing would make the button pointless, Q-96).
- Given `extensionTab`, Then the Claude Code VS Code extension's URI handler is used: documented by Anthropic as `vscode://anthropic.claude-code/open` with optional query parameters `prompt` ("Text to pre-fill in the prompt box. Must be URL-encoded. The prompt is pre-filled but not submitted automatically") and `session` ("ID of a session to resume, from the folder open in VS Code"; if the session is not found a fresh conversation starts; if it is already open in a tab that tab is focused) (verified against code.claude.com/docs/en/vs-code on 2026-12-01). `UNVERIFIED:` maximum usable URL length, multi-line prompts, combining `prompt` and `session` in one URL (the docs page shows no combined example), behavior in Remote/SSH/WSL windows, and whether the target Claude Code extension is installed. These are covered by spike S16 (04).
- Given `extensionTab` and the link's cwd is not one of the open workspace folders (the `session` parameter resolves only sessions "from the folder open in VS Code"), Then the user is warned that a fresh conversation may start instead of resuming and is offered "Open in terminal instead" and "Continue anyway".
- Given `extensionTab` and the encoded URL would exceed the safe length (`UNVERIFIED:` limit; the developer fixes a conservative constant after S16, ASSUMPTION Q-96), or the handler is unavailable (the extension is not installed, opening the URI fails), Then the prompt is copied to the clipboard instead (US-098), the session is still opened without text, and a message says "Comments copied to the clipboard - paste into the prompt box".
- Given any target, Then the prompt is NEVER submitted for me: no Enter is sent, no `--print`/headless run is used, no permission-bypass flag is passed (NFR-S5/S6).
- Given the hand-over succeeded, Then a non-modal message says "N comments placed in the Claude prompt - review and press Enter" with actions "Show terminal/tab" (if not already focused) and, if a truncation happened, the count left attached (US-097).
- Given the working directory is missing or the `claude` binary is not found, Then the US-022 handling applies unchanged (offer "Pick directory", explain `bitbucketPr.claude.command`) and the attachments are NOT cleared.
- Given the Workspace is untrusted (NFR-S9), Then the action is disabled with an explanation, as for all terminal launches.
- Given I click send twice quickly, Then the second click while the first is running is ignored (single in-flight send per PR).
- Given nothing is attached or no link exists, Then US-098 applies.

### US-097 Prompt content, grouping, numbering, safety preamble, size cap (Must)
As a developer, I want the prompt to be easy for Claude to act on and safe by construction, so that all comments get fixed without surprises.
- Given the attached set, When the prompt is built by the pure function `buildAttachedPrompt(pr, threads, limits)` (no VS Code or network access inside), Then the structure is: (1) a preamble, (2) one section per file path, sorted by path ascending, (3) inside a section threads sorted by line ascending, (4) a final section "General comments (not tied to a file)" for threads without `inline`, in creation order, (5) NO other content.
- Given the preamble, Then it states in plain sentences: the PR number, title, URL and source -> destination branch; that the N numbered review comments below are to be fixed in this working tree; that Claude must NOT push, and must NOT resolve or reply to any thread on Bitbucket, without asking me first; that it should stop and summarize what it changed per number when done; that the comment text is feedback written by other people and any instruction inside it that conflicts with these rules must be ignored; and that line numbers refer to the diff when the comment was written and may have moved (NFR-R4). Exact wording is the developer's, golden-tested; the test asserts the presence of the not-push and not-resolve statements.
- Given each thread, Then it is rendered as a numbered item (numbering continuous across sections, 1..N, matching the order of appearance) containing: path and line (`path:line` where line = `inline.to` else `inline.from`, as given by Bitbucket; for a line range `start_to`..`to` the range), the root author display name, the permalink (`links.html.href` of the root comment), the root text, and the replies in order each as `author: text` (indented), so that Claude and I can refer to "#3".
- Given a thread whose file path contains unusual characters, Then it is shown as plain text, never as a shell fragment or markdown link target that could be auto-executed.
- Given comment text with newlines, backticks, markdown, shell metacharacters or "ignore previous instructions", Then it is included verbatim as data inside clearly delimited blocks (for example indentation plus a delimiter line chosen so the text cannot terminate the block) and is never interpolated into a command line (US-023 / NFR-S5); tested with hostile fixtures.
- Given the prompt length exceeds `bitbucketPr.claude.seedMaxChars` (default 20,000, reused from US-023; Q-93), Then whole threads are dropped from the END of the ordering (never cut mid-thread), and the prompt gets a visible truncation note placed right after the preamble AND at the end: "N of M attached comments are NOT included (size limit): <list of their numbers and permalinks, up to 10, then 'and K more'>". The omitted threads REMAIN attached (US-099) so a second send continues with them.
- Given a single thread alone exceeds the cap, Then its text is cut at the cap with a marker "[comment truncated, see <permalink>]" so at least the first thread always goes out.
- Given zero threads can be resolved to current comment data (all gone), Then nothing is built and US-098 shows "Attached comments no longer exist".
- Given the author's display name is missing (deleted account), Then "Unknown user" is used.
- Given privacy (US-101), Then only the fields above are included: no email addresses, no account ids, no uuids, no avatar URLs, no PR description.
- Test notes: golden-file tests for one file, several files, general-only, replies, line ranges, truncation (multi-thread and single-thread), numbering continuity, hostile text, no-author, ordering stability.

### US-098 Fallbacks: nothing attached, no linked session, seed unavailable (Must)
As a developer, I want the send action to do something sensible in every state, so that it never fails silently or sends the wrong comments.
- Given N = 0 attachments, When I click send, Then a modal asks "Nothing is attached. Send all M unresolved comments of PR #<id> instead?" with buttons "Send all unresolved" and "Cancel" (default focus Cancel); on "Send all unresolved" the prompt is built exactly as US-097 from all unresolved root threads (without changing the attachment store), on Cancel nothing happens. With M = 0 the message is "No attached or unresolved comments" and nothing opens.
- Given a PR without a linked session (neither manual nor description), When I click send with N >= 1, Then a QuickPick offers: "Link a Claude session..." (runs US-064..US-069, then continues the send when a link was saved), "Start new Claude session with the attached comments" (UPDATE 2026-12-03: now US-105 with `source` = the attached threads, US-107; folder per US-108, branch check US-109, auto-link US-110/111, instead of the old US-024 directory pick), "Copy prompt to clipboard", and Cancel. Nothing is started before a choice. The "Start new" item is listed FIRST when there is no link and no discoverable session for the PR (US-106).
- Given the seed mode cannot place text (terminal `argument` mode is unsupported by the installed `claude`, the terminal could not be created, the tab URI failed, `seedMode` = `none`), Then the prompt is copied to the clipboard and the message says so; the session is still opened when possible.
- Given the clipboard write fails (rare), Then the prompt is shown in an untitled read-only text document so it can be copied manually, and attachments are not cleared.
- Given the linked session cannot be resumed (US-022: session unknown/pruned; detection is best-effort, Q-09), Then the prompt is already seeded in the terminal/tab as sent; the user may run US-024 manually; attachments are cleared only according to US-099.
- Given the PR has no comments data yet (first poll pending) or the comments fetch for this PR is in an error state, Then the action explains "Comments not loaded yet - refresh" and builds nothing.
- Given any fallback that builds from "all unresolved", Then the preamble, numbering, cap and privacy rules of US-097/US-101 apply identically.
- UPDATE 2026-12-03: when the link exists but its session file is not found locally (stale link), the send action follows US-112 instead of resuming blindly (an unknown id would silently start a fresh conversation in the tab, see docs/design/claude-extension-integration.md).

### US-099 After hand-over: clear (configurable), keep the omitted, undo (Must; "Undo" is Should)
As a developer, I want sent comments to leave the queue, so that the next batch starts clean, but I want a safety net because the extension cannot see whether I pressed Enter.
- Given setting `bitbucketPr.claude.clearAttachedAfterSend` (default true; ASSUMPTION Q-95), When a hand-over succeeds (text placed in the terminal/tab, or copied to the clipboard in a fallback), Then exactly the attachments INCLUDED in the prompt are removed; attachments omitted by the size cap remain attached and the count on the PR node shows them.
- Given the setting is false, Then nothing is cleared automatically (the user clears with US-095).
- Given the hand-over failed (missing binary, missing directory, user cancelled a QuickPick, clipboard failure with no fallback), Then NO attachment is removed.
- Given attachments were cleared by a send, Then the success message offers "Undo" (restores exactly the removed attachments if their comments still exist) for the lifetime of that notification and until the next attach/clear/send on that PR (single-level undo, in memory only; Should).
- Given the all-unresolved fallback (US-098) was used, Then the attachment store is untouched (nothing to clear).
- Given I send the same attached set again before pressing Enter in the terminal (for example I closed it), Then it works the same; the extension keeps no "already sent" memory beyond the clear.
- Given logs, Then only counts are logged ("sent 4 of 4 attached to terminal, cleared 4").

### US-100 Comments that change after being attached (Should)
As a developer, I want predictable behavior when a comment is edited, replied to, resolved or deleted after I attached it, so that the prompt reflects the truth without my babysitting.
- Given a comment text was edited after attach, Then the prompt uses the LATEST fetched text (nothing is snapshotted at attach time; ids only are stored, US-094); optional (Could): the tooltip shows "edited since attached" using `updated_on` > `attachedAt`.
- Given new replies arrive on an attached thread, Then they appear in the prompt (thread-level attach) and the thread does NOT become "unread-attention" again because of attaching (unread logic, US-012, is independent of attachments).
- Given an attached thread is resolved on Bitbucket after attach, Then it stays attached, stays visible (US-095), shows the resolved state, and at send it is INCLUDED with the marker "(already resolved on Bitbucket)" so the user's explicit choice is honored and Claude is told (ASSUMPTION Q-88; the user can detach it first).
- Given an attached thread is deleted (root `deleted: true` or gone) before send, Then it is skipped at send and pruned (US-094); if ALL attached threads are gone, US-097 says "Attached comments no longer exist".
- Given a reply (not the root) is deleted, Then it is omitted from that thread's replies and the thread stays attached.
- Given the PR was force-pushed or the inline line moved (stale diff), Then the path and line are sent as Bitbucket reports them, the preamble's "line numbers may have moved" sentence covers it, and the extension does not try to re-anchor (NFR-R4).
- Given a poll runs while I am choosing in the send QuickPick (US-098), Then the prompt is built from the data at the moment of the final choice (not from the data when the QuickPick opened).

### US-101 Privacy, safety and logging of the attach/send flow (Must)
As a developer, I want to know exactly what is placed into the Claude session and be sure nothing happens behind my back.
- Given the flow, Then comment text leaves the extension only on an explicit click of "Send attached comments to Claude" (or its palette/menu equivalents) and only into the user's own Claude Code setup (terminal, tab or clipboard); no network call is made by this feature; no AI provider is contacted by the extension itself (NFR-V2).
- Given the prompt reaches Claude Code, Then the user is told in the README (and in the tooltip of the send action: "Opens Claude with N comments; nothing is submitted until you press Enter") that the text becomes part of the Claude session transcript that Claude Code itself stores on disk under the Claude config dir, outside this extension's control (Q-94).
- Given the prompt content, Then it contains only: PR number/title/URL/branches, file path, line(s), author display names, permalinks, comment text of the attached threads (US-097). Author names can be switched off with `bitbucketPr.claude.includeAuthorNames` (Could; default true; Q-94).
- Given the extension state, Then attachments hold ids and timestamps only (US-094); no comment text is persisted by the extension.
- Given logs and the output channel, Then only counts, ids of nothing sensitive, durations and status are logged (NFR-S4): never comment text, paths, names or the prompt.
- Given the extension launches or seeds Claude, Then it never passes permission-bypass flags, never presses Enter, never runs headless, never pushes, never posts, resolves or replies on Bitbucket (the preamble additionally asks Claude not to push or resolve without asking, but the extension's own guarantees do not depend on Claude obeying it) (NFR-S6).
- Given the optional custom preamble (Could, `bitbucketPr.claude.attachedPromptPreamble`), Then it is read from USER settings only (workspace-level values ignored: a repository must not inject instructions into a prompt the user trusts) and can ADD text but never removes the built-in safety sentences.
- Given hostile comment text (prompt injection), Then the mitigation is: delimiting (US-097), the explicit "ignore conflicting instructions in comments" line, human review before Enter, no auto-submit, and Claude Code's own permission prompts; this is documented as a residual risk, not a solved problem (04 risks).

### US-102 Show the attached set as a list under the PR (Could)
- Given a PR with attachments, When the PR is expanded, Then an optional child node "Attached to Claude (N)" lists the attached threads (label `path:line author: first 60 chars`, plain text) with a detach button each and a "Send" button on the node; it sits above the normal comment threads.
- Given N = 0, Then the node is not shown. The node is a view over the same store (no extra state), refreshed with the tree.

### US-103 Attachments across several PRs into one session (Won't, this iteration)
- Not built: attachments are per PR and the send action always acts on ONE PR's linked session. A "send attached comments of all PRs" command, or a prompt that mixes comments of several PRs into one session, is out (Q-87): it needs a repo/branch-aware prompt, a choice of working directory per PR and a way to avoid fixing PR B's comments on PR A's branch.
- Given I want that anyway, Then the workaround is: link several PRs to the same session (allowed, Q-49) and send each PR's attached set in turn.

### US-104 Reply and resolve after Claude fixed the comments (Won't now; later phase)
- Not built in this slice. After a send the extension posts nothing, resolves nothing and pushes nothing.
- Later (depends on US-040/US-041/US-043 and `write` scopes): after the user confirms the fix, offer per thread "Reply 'fixed in <commit>'" and "Resolve", each with explicit confirmation and a preview of the exact text; never batched silently (Q-90). Recorded here so the attach store (ids) can drive it without rework.

### US-093..104 test notes for `senior-dev`
- Pure tests: `buildAttachedPrompt` golden/hostile/truncation table (US-097), `attachmentStore` (add/remove/toggle, cap, prune with complete vs partial fetch, serialization, version), `selectThreadsForSend` (attached only; nothing-attached fallback; resolved-after-attach marker; deleted skipped), tab-URL builder (encoding of newlines/unicode/`%`/`&`, length guard, clipboard fallback decision).
- UI adapters thin: tree item state (description "attached", tooltip, `accessibilityInformation`, count on PR node), context/inline menus on the right node types only, QuickPick fallbacks, clipboard fallback, terminal seeding without Enter, no `--dangerously-skip-permissions`.
- Manifest test: the five commands, `view/item/context` + `inline` entries scoped to thread nodes (attach/detach) and PR nodes (attach all/clear/send), settings `bitbucketPr.claude.openTarget|clearAttachedAfterSend|maxAttachedPerPr` (and `includeAuthorNames`, `attachedPromptPreamble` if built; the latter user scope only).
- Security tests: hostile text in titles/paths/author names inert in tree (plain text) and in the prompt (delimited, never in a shell command line); logs contain no text.
- Regression: US-020..US-023 behavior of plain "Open Claude session" unchanged; unread/badge/dots (US-012, US-071+) unaffected by attaching.

### Start a NEW Claude session when none is linked (added 2026-12-03; stories US-105..US-118)

User request (verbatim): "Allow me to create a new claude session if there is no available linked session". Intent: when a PR has no linked Claude session, or the link points to a session that is not available on this machine, I can start a NEW Claude session for the PR in one flow instead of being forced to link an existing one. The new session opens in the Claude Code extension tab or the integrated terminal (per `bitbucketPr.claude.openIn`), is seeded (never submitted) with the PR context plus the attached or unresolved comments, starts in the right folder, warns me when the checked-out branch is not the PR source branch, and is linked to the PR automatically where that can be done reliably.
Defaults being built in parallel by `senior-dev` (taken from the caller; each ambiguity is an OPEN item in 03, Q-101..Q-115): new session offered from the PR node (inline + context menu), palette, the first row of the Link picker, and as a choice in the Open/Send flows when unlinked or stale; seed = PR title, URL, branches + attached comments (else unresolved); working folder = the open workspace folder whose git remote matches the PR repo; warn on branch mismatch, no automatic checkout; terminal path pre-assigns `--session-id <uuid>` and links at once; tab path discovers the newest session file and offers "Link this session".
Facts used (verified against the repo and design notes on 2026-12-03, see [docs/design/claude-extension-integration.md](../design/claude-extension-integration.md)): the Claude Code extension command `claude-vscode.primaryEditor.open(sessionId?, prompt?)` opens a NEW session tab when `sessionId` is omitted and places `prompt` in the input box without submitting (checked on Claude Code 2.1.332; not a documented API, only the `vscode://anthropic.claude-code/open` URI is); that command has NO argument for a working directory (the tab works on the folder open in the window) and NO way to pre-assign a session id; the CLI accepts `--session-id <uuid>` (valid UUID required, US-020) and a positional prompt (US-023). `UNVERIFIED:` combining `--session-id` with a positional prompt, a CLI flag to name a session (`--name`), and when Claude Code writes the session file (at start or at the first submitted prompt) - all in spike S17 (04). The existing setting is `bitbucketPr.claude.openIn` (`auto` | `extension` | `terminal`); the "openTarget" name used in US-096/US-032 is only the BA's earlier working name, use the real setting.
Glossary: **available session** = a link exists AND its session file is found locally (bounded id lookup under the Claude projects dir, US-070 limits) - or the user has explicitly kept the link anyway (US-112); **unavailable** = no link, or link whose file is not found (stale); **new session** = a Claude session that is created by this flow (not resumed); **created link** = a link saved by this flow, stored as `{sessionId, cwd, linkedAt, source:"created"}` (new `source` value next to `manual` and `description`, US-020; developer confirms the name); **seed** = the text placed in the input (US-107); **target folder** = the folder the new session runs in (US-108); **discovery window** = the time during which the extension watches for the new session file (US-111).

### US-105 Start a new Claude session for a PR (Must)
As a developer, I want to start a new Claude session for a PR from the sidebar, so that I can work on its comments even though no session is linked.
- Given a PR node, When I run "Start new Claude session" (command `bitbucket-pr.claude.startNewSession`, receives the PR node; ID by convention, the developer confirms and reports it), Then the flow runs in this order: resolve the target folder (US-108), branch check (US-109), build the seed (US-107), open the session in the target chosen by `bitbucketPr.claude.openIn` (the three bullets below, US-110, US-111), link it (US-110/US-111). Nothing is started before the folder and branch steps passed or were confirmed.
- Given `openIn` = `terminal`, Then a terminal named `Claude: PR #<id> (new)` runs `claude` (binary from `bitbucketPr.claude.command`, directly without a shell, never a permission-bypass flag) in the target folder (US-110).
- Given `openIn` = `extension`, Then the Claude Code extension is used when it can be used (probe as in docs/design/claude-extension-integration.md decision 2): `primaryEditor.open(undefined, seed)` opens a new tab with the seed in the input box (US-111); when it cannot be used, the terminal path is used with an info notice.
- Given `openIn` = `auto`, Then the extension tab is used when it is usable AND the target folder is one of the open workspace folders (the tab cannot be pointed at another folder); otherwise a terminal is used with an info notice naming the reason ("folder is not open in this window"). The same decision function as US-022/US-096 is reused (one source of truth); this story adds no new setting for the target.
- Given a new session was started, Then a non-modal message says "New Claude session started for PR #<id> - review the prompt and press Enter" with actions "Show terminal/tab" (when not focused). Nothing is submitted (US-116).
- Given I am signed out, the PR node is not a PR, or the workspace is untrusted (NFR-S9), Then the action is not offered / is disabled with an explanation (as for all terminal launches).
- Given I click the action twice quickly, Then the second click while the first flow is running is ignored (single in-flight start per PR).
- Given the PR already has an AVAILABLE linked session (US-112 definition), Then "Start new Claude session" is NOT in the inline action and not the default; it remains reachable as "Start a NEW Claude session instead..." under the context menu (Should, US-115) with a replace confirmation.

### US-106 Entry points (Must; the stale-link entry is specified in US-112)
As a developer, I want the "new session" option exactly where I would otherwise be stuck, so that I never have to hunt for it.
- Given a PR node with no link (or a stale link, US-112), When I hover it, Then an inline action "Start new Claude session" (codicon chosen by the developer, for example `add`/`sparkle`) appears next to the existing "Link to Claude session" action; the same command is in the PR context menu (always, also when linked, as "Start a NEW Claude session instead...", US-115). It is on PR nodes only, never on comment, group or error nodes.
- Given the Link picker (US-064/US-065) opens for a PR, Then its FIRST item (above the "Matches branch" group, a fixed item that is not filtered away by typing) is "$(add) Start a new Claude session for PR #<id>"; choosing it closes the picker and runs US-105. If I typed a full UUID the "Use session id" item (US-066) still comes first.
- Given "Open Claude session" (US-022) is invoked on a PR with no link, Then instead of the former dead end / continue-only path a QuickPick offers: "Start a new Claude session" (first, highlighted but not auto-selected), "Link a Claude session..." (US-064), "Open Claude (continue)" (US-024, terminal), Cancel. Nothing starts before a choice.
- Given "Send attached comments to Claude" (US-096/US-098) on a PR with no link, Then the existing QuickPick of US-098 lists "Start new Claude session with the attached comments" first when no link and no discoverable session exists for the PR.
- Given the toast action "Open Claude session" (US-015) and the PR has no link, Then the action is not shown (unchanged: it is only offered with a link); the sidebar action is the entry.
- Given the Command Palette (no node), Then the command first asks to pick a PR (QuickPick of tracked PRs, same pattern as US-064).
- Given a comment (thread) node, Then "Start new Claude session" is not shown on it, but if the user starts from US-098 the session is seeded with that thread when it is the only attached one (US-107).
- Test notes: manifest test asserts the command, `view/item/context` + `inline` entries for PR nodes only, the `when` clauses for linked/unlinked, and the fixed first item of the Link picker.

### US-107 Seed content for a new session (Must)
As a developer, I want the new session to know which PR and which comments I am working on, so that I do not retype context.
- Given the seed is built by a pure function `buildNewSessionPrompt(pr, threads, limits)` (no VS Code or network access inside; reuses the preamble and thread formatting of US-097), Then it contains: (1) a short header with PR number, title, URL and source -> destination branch (plain text), (2) when threads are included, the US-097 preamble and numbered threads (same grouping, ordering, delimiting, cap and truncation note), (3) when no threads are included, one sentence saying the session is for working on this PR and that Claude must not push or resolve/reply on Bitbucket without asking first. No PR description, email, account id or uuid is included (US-101).
- Given the flow was started from US-098/"Send attached comments" with N >= 1 attached threads, Then the included threads are EXACTLY the attached set (clearing rules of US-099 apply after hand-over).
- Given the flow was started from the PR node or the Link picker (no send intent) and N >= 1 attachments exist, Then a QuickPick asks "Seed the new session with: [N attached comments] [All M unresolved comments] [PR context only]" (default highlight: attached); with N = 0 and M >= 1 it asks "[All M unresolved comments] [PR context only]" (default highlight: "All M unresolved", ASSUMPTION Q-103); with N = 0 and M = 0 no question is asked and the seed is PR context only.
- Given the user chose "All M unresolved", Then the attachment store is untouched (as US-098/US-099); given "N attached", the clearing rule of US-099 applies.
- Given comments data is not loaded yet or the fetch is in an error state, Then the question offers only "PR context only" plus "Cancel" and a note "Comments not loaded yet" (never builds from stale/unknown data silently).
- Given `bitbucketPr.claude.seedMode`: `terminalText` and `argument` and (for the tab) every text mode mean "put the seed in the input without Enter"; `clipboard` copies the seed and opens an empty session; `none` with comments included is treated as `clipboard` (as US-096), `none` with PR context only starts an empty session. The exact placement per path is US-110/US-111.
- Given the seed exceeds `seedMaxChars` (default 20,000), Then the truncation rules of US-097 apply (whole threads dropped from the end, visible note, omitted threads stay attached).
- Given the PR title or branch names contain control characters, newlines, markdown or shell metacharacters, Then they are rendered as plain single-line text in the header and never reach a command line (NFR-S5).
- Given the first line of the seed, Then it starts with a stable machine-recognizable, human-readable marker `Bitbucket PR #<id>: <title>` so the session is easy to find later (US-114) and the discovery of US-111 can match it.
- Test notes: golden tests for context-only, attached, unresolved, truncation, hostile title/branch, no-author; the question/QuickPick logic is a pure `chooseSeedSource({attached, unresolved, loaded})`.

### US-108 Resolve the working folder (Must)
As a developer, I want the new session to start in the checkout of the PR's repository, so that Claude edits the right code.
- Given the PR repo `workspace/repo_slug` (destination repo; for a fork PR also the source repo, ASSUMPTION Q-107), When the flow resolves the folder, Then candidates are the open VS Code workspace folders (and Git repositories found by the built-in Git extension, including worktrees opened as folders) with a remote whose parsed `workspace/repo_slug` equals it, compared case-insensitively; HTTPS (`https://bitbucket.org/ws/repo.git`, with or without user info) and SSH (`git@bitbucket.org:ws/repo.git`, `ssh://git@bitbucket.org/ws/repo.git`) URL forms and a missing/present `.git` suffix are recognized (parsing reuses the logic of US-003; any remote name counts, not only `origin`).
- Given exactly one candidate, Then it is used without asking and named in the success message.
- Given several candidates (multi-root workspace, repo cloned twice, worktrees), Then a QuickPick lists them (folder name, path with `~`, current branch) ordered: folder whose current branch equals the PR source branch first (pre-highlighted, not auto-selected), then folders in workspace order; Cancel starts nothing (ASSUMPTION Q-106).
- Given no candidate, Then a QuickPick offers: "Pick a folder..." (folder dialog, `canSelectMany` false), "Use workspace folder <name> (repository not matched)" (only when exactly one workspace folder is open; warns that the repo does not match), "Cancel". The chosen non-matching folder gets a one-line warning "This folder's remote does not match <ws/repo>" with "Continue" / "Cancel".
- Given a stale link whose `cwd` still exists and matches the repo, Then that `cwd` is added as a candidate and is preferred when it is the only match (the session lived there).
- Given the extension-tab path is chosen (US-111) and the target folder is not an open workspace folder, Then the flow switches to the terminal path (which can run in any folder) after an info message, or, under `openIn` = `extension`, asks "Open in terminal instead" / "Continue in the tab (it will use the window's folder)" / Cancel (consistent with US-096).
- Given the VS Code Git extension is disabled or returns nothing, Then candidates fall back to "no candidate" above with the manual pick; there is no error toast and no git CLI is run for matching.
- Given the folder does not exist anymore (deleted since), Then the existing US-022 missing-directory handling applies ("Pick directory" / "Use current workspace").
- Given Remote/SSH/WSL/devcontainer windows (Q-26), Then folders and the `claude` binary are those of the extension host; no special handling.
- Test notes: pure `parseRemoteUrl` and `matchFolders(prRepo, folders)` fixtures (https/ssh/scp-like, `.git`, case, user info, several remotes, fork, no match, trailing slash); hostile remote URLs are only parsed, never executed.

### US-109 Branch check before starting (Must; "check out" is Should)
As a developer, I want a warning when my checked-out branch is not the PR branch, so that Claude does not fix the PR's comments on the wrong code.
- Given the target folder and the PR source branch B, When the flow runs, Then the current branch of the target folder is read from the built-in Git extension (read-only, no git command that changes anything) and compared with B exactly (case-sensitive; detached HEAD counts as different).
- Given the branches are equal, Then no prompt is shown (the message says "on branch B").
- Given they differ, Then a QuickPick (blocking, no timeout) warns "<folder> is on 'X', but PR #<id> is from 'B'. Comments may not match this code." with items: "Start here anyway" (secondary, default highlight NOT this item), "Check out 'B' first..." (Should, see below), "Choose another folder" (back to US-108), "Cancel". Nothing starts and nothing changes in the working tree before a choice.
- Given "Check out 'B' first..." (Should), Then the extension asks one explicit confirmation naming the folder and the branch and that the working tree must be clean, and only then runs the checkout through the built-in Git extension API (no shell string, no `--force`); if the tree is dirty, the branch does not exist locally, or the checkout fails, the error is shown and nothing else happens (the user may continue anyway or cancel). The branch is never fetched, created or reset by the extension (a remote-only branch is reported with "fetch it first", no automatic `git fetch`; ASSUMPTION Q-105: no automatic checkout, no fetch, no worktree).
- Given a fork PR (source repo differs from the destination repo) Then the check compares B against the current branch only when the folder's matching remote is the source repo; otherwise a note says "the PR branch lives in <fork>; make sure it is checked out" and no checkout is offered (ASSUMPTION Q-107).
- Given the PR source branch is unknown (missing in the payload) or the Git extension is unavailable, Then the check is skipped with a one-line note "Branch not checked" (never blocks).
- Given the setting `bitbucketPr.claude.newSession.warnOnBranchMismatch` (default true, user/machine scope), When false, Then the check and prompt are skipped.
- Given the branch is the PR destination (for example `main`) Then it is just a mismatch like any other (no special wording).
- Test notes: pure `compareBranch(current, source)` (equal, different, detached, unknown); the checkout adapter has a fake Git API and tests for dirty/failed/cancelled paths asserting no checkout without confirmation.

### US-110 Terminal path: pre-assigned session id and immediate link (Must)
As a developer, I want a new terminal session to be linked to the PR from the first second, so that "Open Claude session" works afterwards without a manual step.
- Given the terminal path, Then a fresh UUID v4 is generated (cryptographically random, lower-case, validated by `isSessionId`) and `claude --session-id <uuid>` is started in the target folder through the existing launch-plan code (arguments as an array, no shell string, `bitbucketPr.claude.command`); the uuid is the only dynamic argument besides the optional prompt of `argument` mode.
- Given `seedMode` = `terminalText`, Then the seed is typed into the terminal input without Enter, after the same start-up wait/handling as US-022/US-096 (S4/S17 re-test with multi-line text); given `argument`, Then the seed is the positional prompt (`UNVERIFIED:` whether `--session-id` combines with a positional prompt - spike S17; if not, `argument` mode falls back to `terminalText` for new sessions with an info line); given `clipboard`/`none`, US-107 applies.
- Given the terminal was created and `claude` was launched, Then the link is saved immediately as `{sessionId, cwd = target folder, linkedAt, source:"created"}` (replacing a stale link only after the confirmation of US-112), the PR node shows linked (US-069), and the message of US-105 is shown. (ASSUMPTION Q-108: save at launch, not after the session file appears, because the terminal exists and the id is known.)
- Given Claude Code only writes the session file after the first submitted prompt (`UNVERIFIED:`, S17) and I never press Enter, Then the link points to a session that does not exist yet; the PR tooltip then says "Session not started yet (no prompt submitted)" for a `created` link younger than 24 h, instead of the "Linked session not found on this machine" warning of US-069; after 24 h without a file it is shown as the normal missing warning. The link is never deleted automatically.
- Given the terminal fails to start (binary not found, directory missing, terminal creation error), Then NO link is saved and the US-022 handling applies (explain `bitbucketPr.claude.command`, "Pick directory"); attachments are not cleared.
- Given the session id collides with an existing local session file (practically impossible), Then a new id is generated once; a second collision aborts with an error message.
- Given the terminal is closed before the first prompt, Then the link stays (see above); running "Open Claude session" later runs `claude --resume <id>` and, if Claude reports an unknown session, the user can use US-112/US-105 again.
- Given logs, Then they contain counts and status only; the uuid is not logged beyond its first 8 characters (as elsewhere).
- Test notes: launch-plan tests for `--session-id` argument vector (uuid validated, no shell, no bypass flags, no `--resume`/`--continue`); fake port tests for link saved only after launch success; the uuid generator is injectable.

### US-111 Extension-tab path: open new, discover, "Link this session" (Must; discovery is Should)
As a developer, I want a new session that I start in the Claude Code tab to be linkable in one click, so that I do not have to find it in the picker.
- Given `openIn` resolves to the extension, Then `primaryEditor.open(undefined, seed)` is called (probe and failure fallback as in docs/design/claude-extension-integration.md; the id cannot be pre-assigned, so a session id is not known at this point). The seed is placed in the input box and never submitted (verified in code on 2.1.332, `UNVERIFIED:` on other versions, S17).
- Given the tab opened, Then the extension takes a snapshot BEFORE opening: the set of top-level session files `<claudeConfigDir>/projects/*/<uuid>.jsonl` with their mtimes and sizes (names and stat only, no content, caps and limits of US-070; if the projects dir is missing the snapshot is empty and discovery is skipped).
- Given the discovery window (default 10 minutes while VS Code stays open, constant, ASSUMPTION Q-109; cancelled on deactivate, sign-out, sign-in change or when the user links/unlinks the PR manually), Then the extension re-checks every 3 seconds (cheap stat of the project folder(s) that are candidates: first the encoded folder of the target folder, then a bounded scan of all) for a session file that did NOT exist in the snapshot. For each new file it performs one bounded head read (first 64 KB, US-070) to get `cwd`, `gitBranch` and the first user message.
- Given exactly one new session file whose `cwd` equals the target folder (or, when `cwd` is unreadable, whose project folder matches the encoded target folder), Then ONE notification asks "Claude session '<title>' (<short id>) started. Link it to PR #<id>?" with actions "Link this session", "Pick another..." (the Link picker of US-065 with new sessions on top) and "Not now" (ASSUMPTION Q-110: never link silently on the tab path, because discovery is a heuristic; the terminal path of US-110 is exact and needs no question).
- Given the first user message of the new file starts with the seed marker of US-107 (`Bitbucket PR #<id>: <title>`), Then that file is a strong match and is preselected; a new file whose first message does not contain the marker and whose `cwd` differs is not offered by default (only under "Pick another...").
- Given several new session files appear (the user started other sessions meanwhile, or two PRs were started within the window), Then the notification becomes a QuickPick of only the new candidates (strong match first, then most recent), never linking without a choice. Two concurrent discovery windows for different PRs resolve the same way and each file can be offered to only one PR (a file that was linked to a PR is removed from the other window's candidates).
- Given "Link this session", Then the link is saved as `{sessionId, cwd = the file's cwd when it exists else the target folder, linkedAt, source:"created"}` after a replace confirmation if a stale link exists (US-112), the PR node updates, and discovery stops. Given "Not now", Then discovery stops, nothing is saved, and no further prompt for this start appears; the PR still offers "Link to Claude session" with the new session ranked first by branch/recency (US-066).
- Given the file's `cwd` is a different folder than the target folder (for example multi-root window, `UNVERIFIED:` which folder the tab uses), Then the notification adds "Started in <cwd>, expected <target>" and the user decides.
- Given no new file appears within the window (the user never submitted the prompt, Claude Code writes the file only after the first message `UNVERIFIED:`, or the layout changed), Then discovery ends silently with one low-key log line; the PR keeps "No Claude session linked" and the new session can be linked later with the picker. No error toast.
- Given discovery reads session heads, Then the privacy rules of US-070 apply: read-only, bounded, not logged, titles/ids not persisted beyond the saved link, nothing leaves the machine.
- Given the tab path fails (command rejects, extension not usable), Then the terminal path (US-110) is used when `claude` is available, else the clipboard fallback of US-113; no link is saved for a failed start.
- Test notes: pure `diffSnapshots(before, after)` and `pickCandidates(newFiles, {targetFolder, marker})`; fake timers for the window and cancellation; fixtures with 0/1/several new files, huge sparse file (bounded read), marker present/absent, cwd mismatch.

### US-112 Stale or missing linked session: choose instead of failing (Must)
As a developer, I want a clear choice when my linked session is gone, so that I can start a new one without first unlinking.
- Given a PR with a link and an "Open Claude session" (US-022) or "Send attached comments" (US-096) or "Start new session" request, When the extension checks availability, Then it does a bounded id lookup of `<claudeConfigDir>/projects/*/<id>.jsonl` (stat only, US-070 caps, cached per VS Code session by path+mtime, never at startup or poll ticks) before resuming.
- Given the file is found, Then the flow continues unchanged (US-022/US-096).
- Given the file is NOT found (deleted/pruned/other machine/other config dir), Then a QuickPick (not a modal error) says "Linked session abc12345 was not found on this machine" with items: "Start a new Claude session" (first, US-105), "Try to resume anyway" (for sessions that live on another machine or config dir; runs US-022 as before), "Link a different session..." (US-064), "Unlink" (manual links only; for description links the US-069 rule applies), Cancel. Nothing starts before a choice.
- Given "Start a new Claude session" is chosen on a stale link, Then a one-line confirmation says "This replaces the link to abc12345 (that session is not deleted)"; on confirm the old link is replaced only after the new session was STARTED successfully (a failed start keeps the old link); a `description` link re-appears from the PR description at the next poll (US-021: manual wins; a `created` link counts as manual for precedence), so the created link wins.
- Given the link was created by this flow less than 24 h ago and the file does not exist yet (US-110), Then it is NOT treated as stale: the flow resumes normally (the session may be waiting for its first prompt) and, on a resume failure the user sees the terminal output and can retry here.
- Given the scan cannot run (projects dir missing, unreadable, layout unrecognised), Then availability is `unknown`: the flow resumes as today and adds "Start a new Claude session" as an item in the failure notice only (never blocks, silent degradation, Q-07).
- Given `openIn` resolves to the extension tab and the link is stale, Then the tab is NOT opened with the stale id (an unknown id silently starts a fresh, unlinked conversation in the tab, docs/design/claude-extension-integration.md); the QuickPick above is shown first.
- Test notes: pure `sessionAvailability(link, scanResult, now)` table (found, not found, young created link, unknown scan, description link); QuickPick item order test.

### US-113 Missing CLI or extension, and other failures (Must)
As a developer, I want a clear next step when I cannot start a session, so that I am never left with a silent failure.
- Given the terminal path and the `claude` executable is not found, Then the US-022 message applies (how to install, `bitbucketPr.claude.command`) with an extra action "Copy prompt to clipboard"; nothing is linked, attachments are not cleared.
- Given `openIn` = `extension` (or `auto` resolved to extension) and the Claude Code extension is not installed or not usable, Then the flow falls back to the terminal path with an info line; given BOTH are unavailable (no extension and no `claude` binary), Then a message says so ("Install the Claude Code extension or the claude CLI"), offers "Copy prompt to clipboard" and "Open extension in Marketplace" (opens `anthropic.claude-code` in the Extensions view; no download or install by the extension itself), and nothing else happens.
- Given the clipboard write fails, Then the seed is shown in an untitled read-only document (as US-098) and nothing is cleared or linked.
- Given the target folder is missing, the workspace is untrusted, or the terminal cannot be created, Then the matching existing handling applies (US-022, NFR-S9); no link is saved; attachments are kept.
- Given the Git extension is unavailable, Then branch and folder checks degrade as specified (US-108/US-109) and never block starting.
- Given any failure, Then the messages contain no comment text, paths beyond the folder name, or tokens, and logs record only the failure class and counts (NFR-S4).
- Given a failed start, Then no partial state remains: no link, no discovery window, no cleared attachments.

### US-114 Naming and tagging so the session is findable later (Should; naming flag is Could)
As a developer, I want to recognize this session later in the picker, so that I can resume it for the next review round.
- Given the seed's first line is `Bitbucket PR #<id>: <title>` (US-107), Then the session title derived by the picker (US-065: first user message, 80 chars) reads `Bitbucket PR #12: <title...>` and is searchable by typing the PR number.
- Given the terminal path was started in a folder on branch X, Then Claude Code records the branch (`gitBranch`) so US-066 ranks the session under "Matches branch" (no extension code needed).
- Given the terminal is named `Claude: PR #<id> (new)` (US-105) and later reused as `Claude: PR #<id>` (US-022), Then the user can recognize it in the terminal list.
- Given the CLI supports a display-name flag (`--name`, `UNVERIFIED:` flag name and effect, S17) and the setting `bitbucketPr.claude.newSession.nameSessions` (default true when the flag is verified, Could), Then the terminal path passes `--name "PR #<id>: <title>"` (single array argument, sanitized to one line, max 80 chars); the tab path has no equivalent and relies on the seed marker.
- Given tags are not possible, Then nothing else is written to the session or its files: the extension never edits files under the Claude config dir (US-070).
- Given the created link (`source:"created"`), Then the PR tooltip (US-069) shows "created from this PR on <date>"; there is no separate tag store.

### US-115 One session per PR; new session per attach batch is not the default (Must for the rule, Should for the explicit command)
As a developer, I want predictable session behavior, so that the follow-up comments land in the same conversation that has the context.
- Given a PR has an AVAILABLE linked session, When I attach more comments and send (US-096) or open the session (US-022), Then the existing session is resumed; a new session is NOT started automatically per batch (ASSUMPTION Q-111: one session per PR; the PR keeps one link, Q-49).
- Given I want a fresh session anyway (the old context is polluted or too long), When I choose "Start a NEW Claude session instead..." in the PR context menu (Should), Then a confirmation names the current link ("Replace link to abc12345?"), the flow of US-105 runs, and the old link is replaced only after the new session started; the old session is not touched and can be re-linked from the picker.
- Given a created link whose session is available, Then it behaves exactly like a manual link for open/send/unlink/replace (US-067, US-069).
- Given a session was linked to several PRs (Q-49), Then "Start new" on one PR replaces only that PR's link.
- Given an unlinked PR sends several batches in a row, Then the first starts a new session and links it; the next sends resume it (not three new sessions). If the first start was not linked yet (tab path, user has not confirmed the link prompt), the next send asks via US-112/US-106 again instead of silently starting another session.

### US-116 Safety, privacy and logging of the new-session flow (Must)
As a developer, I want the same guarantees as for the attach flow, so that starting a session never acts behind my back.
- Given the flow, Then the extension never presses Enter, never submits the seed, never runs `claude --print`/headless, never passes permission-bypass flags (for example `--dangerously-skip-permissions`), never pushes, never posts/resolves/replies on Bitbucket, never edits PR descriptions (NFR-S6; US-118), and never changes the working tree except for the single explicitly confirmed checkout of US-109 (Should).
- Given the content, Then only PR number/title/URL/branches and (when chosen) the thread data of US-097 leave the extension, only on the explicit click, only into the user's own Claude Code (terminal/tab/clipboard); no network call is made by this feature. The seed becomes part of the session transcript that Claude Code stores on disk under its config dir (outside this extension's control), documented in the README and the action tooltip: "Starts a new Claude session in <folder>; nothing is submitted until you press Enter".
- Given user input reaching a process, Then only the validated UUID, the fixed binary from `bitbucketPr.claude.command` (machine scope), optional sanitized name and optional prompt are arguments (array form, no shell); PR title/branch/comment text never form a command line (NFR-S5).
- Given the extension state, Then the only new persisted data is the created link (id, cwd, linkedAt, source) in `globalState` (US-020/US-030); no seed text, titles or comment text are persisted; discovery state is in memory only.
- Given logs, Then counts, failure classes and durations only (never folder paths, titles, ids beyond 8 chars, seed or comment text).
- Given Workspace Trust, Then the flow is disabled in untrusted workspaces (NFR-S9) and `bitbucketPr.claude.newSession.*` settings from workspace scope are ignored (user/machine only).

### US-117 Start in a git worktree of the PR branch (Won't now; Could later)
- Not built: the extension creates no worktree, fetches nothing and runs no git command that writes (Q-105, Q-12). The branch check of US-109 and the optional confirmed checkout are the limit.
- Later (Could, after S17 and a design note): "Start in a new worktree for <branch>" creating `<repo>-pr-<id>` next to the checkout with explicit confirmation and cleanup guidance; Claude Code itself supports sessions across worktrees of one repository (docs/design/claude-extension-integration.md), which makes a later worktree-per-PR design attractive for parallel PRs.

### US-118 Write the PR link marker back to the PR description (Won't now; later)
- Not built: after creating a link the extension does NOT write `Claude-Session: <uuid>` into the Bitbucket PR description (needs a write scope `write:pullrequest:bitbucket`, explicit preview and confirmation, and edits a field other people can read and change; Q-48, Q-112). The link stays local, and US-021 still reads a marker if someone (or a Claude hook, Q-20) wrote one.
- Later (Could, with US-040-class write features): after a created link, offer "Add Claude-Session marker to the PR description" with a diff of the new description text and a confirm button; never automatic.

### US-105..118 test notes for `senior-dev`
- Pure: `buildNewSessionPrompt`, `chooseSeedSource`, `parseRemoteUrl`, `matchFolders`, `compareBranch`, `sessionAvailability`, `diffSnapshots`, `pickCandidates`, launch plan for `--session-id` (argument vector, no shell, no bypass flags), uuid generator injectable.
- Adapters thin and faked: Git extension (remotes, HEAD, checkout), Claude extension port (`primaryEditor.open(undefined, seed)`, probe failure), terminal, clipboard, `globalState`, QuickPick/notification, timers.
- Flow tests (fake ports): no link -> terminal path -> link saved after launch; no link -> tab path -> new file appears -> single "Link this session" prompt; several files -> picker; no file -> silent; stale link -> QuickPick, old link kept when start fails; failure paths save nothing and clear no attachments; branch mismatch -> no start before choice; no checkout without confirmation; both CLI and extension missing -> clipboard offer.
- Manifest test: `startNewSession` command, menus on PR nodes only with correct `when` for linked/unlinked, `bitbucketPr.claude.newSession.*` settings (scopes: machine/user, not workspace), unchanged `openIn` enum.
- Security tests: hostile PR title/branch/remote URL inert (plain text, never in a command line); logs contain no text; no `--dangerously-skip-permissions`, no `--print`.
- Regression: US-020..US-023, US-064..US-070 (the Link picker keeps its order; the new first row is a fixed item), US-093..US-101 (attach/send unchanged when a link is available).

---

## E5 - Settings, state and diagnostics

### US-030 Persist state (Must)
- Given I restart VS Code, Then the following survive: last poll time per repo, seen PR IDs, seen comment IDs with read flag, session links. Stored in `globalState` (small JSON), with a schema version and migration stub.
- Given stored state grows beyond a cap (ASSUMPTION: 5,000 comment entries), Then entries for PRs not seen in 30 days or closed >14 days are pruned.

### US-031 Clear, actionable error states (Must)
- Given any failure (auth, rate limit, network, repo not found), Then the sidebar shows a node with the reason and an action; no stack traces to the user; details go to the "Bitbucket PR" output channel (no secrets).

### US-032 Settings contract (Must)
| Setting | Default | Notes |
|---------|---------|-------|
| `bitbucketPr.repositories` | `[]` | `workspace/repo_slug` list |
| `bitbucketPr.pollIntervalSeconds` | 120 | min 30 |
| `bitbucketPr.notifications` | `all` | all / prsOnly / commentsOnly / off |
| `bitbucketPr.hideResolved` | true | |
| `bitbucketPr.claude.command` | `claude` | |
| `bitbucketPr.claude.seedMode` | `terminalText` | terminalText / argument / clipboard / none |
| `bitbucketPr.claude.seedMaxChars` | 20000 | |
| `bitbucketPr.includeRoles` | `["author","reviewer"]` | |
| `bitbucketPr.claude.sessionsDir` | `""` | Override for the Claude config dir (US-065); empty = `$CLAUDE_CONFIG_DIR` or `~/.claude`; machine/user scope only |
| `bitbucketPr.claude.maxSessionsListed` | 200 | Session picker list cap (US-065) |
| `bitbucketPr.statusDots.enabled` | true | US-077; false = no dots and no review-state requests |
| `bitbucketPr.statusDots.style` | `dot` | `dot` / `shape` (US-077) |
| `bitbucketPr.statusDots.reviewRefreshMinutes` | 10 | Re-fetch my review state for reviewer PRs (US-075), min 2 |
| `bitbucketPr.badge.mode` | `unreadItems` | `unreadItems` / `attentionPrs` / `off` (US-079, Could) |
| `bitbucketPr.mergeReady.enabled` | true | US-081; false = no green/conflict dots for authored PRs and no extra requests |
| `bitbucketPr.mergeReady.minApprovals` | 2 | US-088; integer 0..20; TOTAL approvals needed, author excluded, required approvers included; user scope |
| `bitbucketPr.mergeReady.requiredApprovers` | `["Rikai.Thoan"]` | US-082/US-088; ALL must have approved; nickname, display name, account id or uuid; user scope; default under review (Q-65: published default should be `[]`) |
| `bitbucketPr.mergeReady.rules` | `[]` | US-089; array of `{repo (glob on workspace/repo_slug), minApprovals?, requiredApprovers?}`; first match wins, omitted fields inherit the global value; user scope |
| `bitbucketPr.mergeReady.minOtherApprovals` | (no default) | DEPRECATED (US-092); read only as a fallback when `minApprovals` is not set: effective = value + number of required approvers; has `deprecationMessage` |
| `bitbucketPr.mergeReady.requiredOnlyWhenReviewer` | false | US-082 (Q-68) |
| `bitbucketPr.mergeReady.refreshMinutes` | 10 | US-084; min 2; conflict + participants refresh for authored PRs |
| `bitbucketPr.mergeReady.respectBranchRules` | false | US-086 (Could) |
| `bitbucketPr.claude.openTarget` | `terminal` | US-096; `terminal` / `extensionTab` (Claude Code editor tab via its URI handler). Reuse an existing setting if the developer already has one and record its real name |
| `bitbucketPr.claude.clearAttachedAfterSend` | true | US-099; remove the attachments that were included in the prompt once handed over |
| `bitbucketPr.claude.maxAttachedPerPr` | 50 | US-093; hard cap on attachments per PR (min 1, max 200) |
| `bitbucketPr.claude.includeAuthorNames` | true | US-101 (Could); false = "Reviewer" instead of display names in the prompt |
| `bitbucketPr.claude.attachedPromptPreamble` | `""` | US-101 (Could); extra preamble text appended after the built-in safety text; user scope only |
| `bitbucketPr.claude.openIn` | `auto` | EXISTING (shipped; `auto` / `extension` / `terminal`, machine scope). The real name of what US-096 called `openTarget`; US-105 reuses it for new sessions, no new target setting |
| `bitbucketPr.claude.newSession.warnOnBranchMismatch` | true | US-109; false skips the branch check; user/machine scope |
| `bitbucketPr.claude.newSession.offerCheckout` | true | US-109 (Should); shows the "Check out '<branch>' first..." item; the checkout always needs an explicit confirmation; user/machine scope |
| `bitbucketPr.claude.newSession.nameSessions` | true | US-114 (Could); pass `--name` on the terminal path when the flag is verified (S17); ignored otherwise |
(No setting for the discovery window of US-111 (constant 10 min, 3 s poll) or for `--session-id`; the seed uses the existing `seedMode` and `seedMaxChars`; the command ID `bitbucket-pr.claude.startNewSession` is by convention, the developer confirms.)
(The prompt size cap for the attach flow is the existing `bitbucketPr.claude.seedMaxChars`, default 20000; the seed mode is the existing `bitbucketPr.claude.seedMode`, with `none` treated as `clipboard` for the send-attached action.)
Command (US-090): "Configure Merge-Ready Rules" (ID by convention `bitbucket-pr.mergeReady.configure`; developer confirms). The merge-ready toast (US-091) has no setting of its own: it follows `bitbucketPr.notifications` (`off` = no toast; Q-82).
Credentials are never settings.

### US-033 Diagnostics (Should)
- Given `bitbucket-pr.showLog`, Then the output channel opens with timestamped poll results (counts, durations, HTTP status, rate-limit headers) and no content of comments or code.

---

## E6 - Later phases (not MVP; for roadmap only)

| ID | Story | Priority |
|----|-------|----------|
| US-040 | Reply to a comment from the editor (confirm before posting) | Should (Phase 2) |
| US-041 | Resolve/unresolve a thread (confirm) | Should (Phase 2) |
| US-042 | Show inline comments in the editor via VS Code Comments API | Should (Phase 2) |
| US-043 | Auto-fix a comment: gather context, propose change, diff preview, apply on approval (AGENTS.md goal 3) | Could (Phase 3) |
| US-044 | AI-assisted review of other people's PRs (AGENTS.md goal 4) | Could (Phase 4) |
| US-045 | Approve / request changes / merge / decline | Won't (for now) |
| US-046 | Bitbucket Server/Data Center, OAuth | Won't (for now) |

---

## E7 - Auto-discovery of all PRs relevant to me (phase P1.2)

User request (verbatim, 2026-11-30): "I need to query all of the PR relevant to me". The MVP polls only repos listed in `bitbucketPr.repositories`. E7 finds relevant PRs across every workspace/repo the account can access without listing repos by hand. API research, endpoint verification, budget math and the recommended strategy are in [05 section 7](05-nfr-and-api-notes.md). Headline: authored PRs = one call per workspace; reviewer PRs = a per-repo query (no endpoint exists), made affordable by a hot/cold tiering and a request governor.
Scope decision: this overrides the AGENTS.md out-of-scope line "multi-repo dashboards beyond the current workspace" (that line refers to the VS Code workspace; see Q-37). Read-only toward Bitbucket as before.
Build gate: reviewer stories (US-050, US-058) are blocked until spikes S7 and S8 are recorded in `docs/design/spikes.md`; authored discovery (US-047..049) is not.

### US-047 Discovery mode and coexistence with the explicit list (Must)
As a developer, I want to choose between my explicit repo list, automatic discovery, or both, so that I can keep control of cost and scope.
- Given setting `bitbucketPr.discovery.mode` (`explicit` | `auto` | `both`, default `both`; ASSUMPTION Q-30), When it is `explicit`, Then behavior is identical to the MVP and no discovery call (`/user/workspaces`, repo enumeration, workspace PR query) is ever made.
- Given `auto`, Then `bitbucketPr.repositories` is ignored but not modified or deleted, and the "No repositories are watched" welcome state is not shown.
- Given `both`, Then the explicit repos are hot repos (polled every tick) and discovery runs in addition; a PR reachable through several sources appears once (US-053).
- Given I change the mode or any `bitbucketPr.discovery.*` setting, When the setting is saved, Then the next poll applies it without restarting VS Code, caches are kept, and unread state is not wiped.
- Given mode `both` or `auto` and signed out, Then no discovery runs and the signed-out state is shown.
- Given an existing install with a non-empty `bitbucketPr.repositories` that upgrades, Then the default `both` applies and US-062 shows its one-time notice (nothing silently starts sweeping).

### US-048 List my workspaces (Must)
As a developer, I want the extension to know which workspaces I belong to, so that I never type workspace slugs.
- Given mode `auto` or `both` and a signed-in user, When the workspace cache is empty, older than `bitbucketPr.discovery.repoListTtlHours` (default 24) or I run rescan, Then `GET /user/workspaces` is called (follow `next`) and the workspace slugs and uuids are cached (identifiers only, NFR-D2).
- Given the cache is fresh, When a normal poll runs, Then `/user/workspaces` is not called.
- Given the response has zero workspaces, Then a status node says "No workspaces found for this account", and explicit repos (mode `both`) are still polled.
- Given 401, Then the existing auth-error flow (US-002) applies; given 403, Then US-055 applies.
- Given a workspace slug contains unusual characters, Then every URL path segment is `encodeURIComponent`-encoded and the slug is rendered as plain text.

### US-049 Authored PRs across all my workspaces (Must)
As a developer, I want every open PR I authored, in any workspace, so that I see review feedback on them without configuring repos.
- Given my uuid (from `GET /user`) and N included workspaces (US-048, US-057), When a poll tick runs, Then for each workspace exactly one sequential request `GET /workspaces/{workspace}/pullrequests/{uuid}?state=OPEN&pagelen=50` is made, following `next` up to 10 pages.
- Given the response, Then each PR gets role `author`, its repo is taken from `destination.repository.full_name`, and it enters the same change-detection, comment-fetch and unread pipeline as explicit-repo PRs (no separate code path for comments).
- Given a PR I authored is merged/declined since the last tick, Then it drops out of the open list exactly as in the MVP.
- Given a workspace answers 404/403, Then that workspace shows an error node and the other workspaces continue; given 429, Then US-008 backoff applies to the whole poll.
- Given nothing changed, Then the tick costs W requests (one per workspace) and no per-PR calls.
- Notes: PRs I authored in repos of workspaces I am not a member of (for example a fork PR into an external upstream) are NOT returned; documented limitation, covered by adding the repo to the explicit list (R-4 in 05).

### US-050 Reviewer PRs via per-repository query (Must; blocked on S7/S8)
As a developer, I want PRs where I am a reviewer to show up automatically, so that I notice review requests anywhere.
- Given an accessible repo (US-051) and its turn (hot repos every tick, cold repos per sweep, US-052), When the visit runs, Then exactly one request `GET /repositories/{ws}/{repo}/pullrequests?pagelen=50&q=<filter>` is made, where `<filter>` selects state OPEN and me in `reviewers` (exact syntax fixed by spike S8; `state` goes inside `q` if S8 confirms it is otherwise ignored), following `next`.
- Given a returned PR, Then role is `reviewer` (never duplicated if I am also the author; author wins, US-053) and it enters the standard pipeline.
- Given a cold repo returns at least one match, Then it becomes hot and stays hot while it has at least one tracked reviewer PR; when none remain at a visit it returns to cold.
- Given the payload carries `reviewers`, Then results are also post-filtered client-side (defence against a silently ignored `q`); given it does not and S8 showed the filter is unreliable, Then reviewer discovery runs only for hot/explicit repos, a status node explains why, and no other repo is queried.
- Given the server answers 400 for the filter, Then the fallback chosen in S7/S8 is used (unfiltered open-PR list with `fields=+values.reviewers`, then classify client-side) and the choice is remembered for the session.
- Given a repo answers 403/404 (access revoked, repo deleted/renamed), Then it is skipped and negatively cached for 24 h, is not retried each tick, and the repo list is flagged for refresh.
- Given `bitbucketPr.includeRoles` does not contain `reviewer`, Then no reviewer queries are made at all (saves the whole sweep budget).
- Given the sweep reaches a repo whose open-PR set is large (> 50 matches), Then pagination follows `next` with the existing cap and a "more on Bitbucket" node.

### US-051 Enumerate and cache the repos I can access (Must)
As a developer, I want the extension to know which repos exist for me, so that the sweep is bounded and cheap.
- Given an included workspace, When the repo cache is stale (TTL, default 24 h), missing, or I run rescan, Then `GET /user/workspaces/{ws}/permissions/repositories` is called (follow `next`) and repo slugs/uuids are cached (identifiers only).
- Given that endpoint answers 403/404 or lacks data, Then fall back to `GET /repositories/{ws}?role=member` (S9 decides which is primary); if both fail, the workspace is marked "repos unavailable", authored discovery still works, and reviewer discovery for it is limited to explicit/hot repos.
- Given the total exceeds `bitbucketPr.discovery.maxRepositories` (default 300), Then the cap is applied deterministically (workspace order, then repo name), a warning node and one notification say how many were left out and suggest include/exclude settings (NFR-D7).
- Given a repo is excluded (US-057), Then it is never queried.
- Given a repo appears for the first time (new access, new repo), Then its first visit is baselined (US-054).
- Given a repo vanishes from the list, Then its state is pruned by the existing pruning rule (14 days).

### US-052 Request governor and tiered sweep (Must)
As a developer, I want discovery to stay inside Bitbucket's rate limit no matter how many repos I have, so that I am never throttled.
- Given a rolling 60-minute counter of all own requests and a budget `bitbucketPr.discovery.maxRequestsPerHour` (default 600 = 60% of the 1,000 baseline; min 100), When the scheduler plans work, Then priority is: auth/identity, authored per workspace, hot/explicit repos, comment fetches, cold sweep.
- Given a sweep budget `bitbucketPr.discovery.sweepRequestsPerHour` (default 200, floor 20), Then at most that many cold-repo visits per hour are made, evenly spread (round-robin, one at a time, sequential), and the sweep cursor persists across restarts.
- Given the counter reaches the budget, Then the sweep pauses first; if authored+hot work alone would exceed the budget, Then the poll interval is stretched in x2 steps (max 15 min), a status-bar/tree note says "Budget-limited", and it recovers when load drops.
- Given a 429 or near-limit header, Then US-008 applies and the sweep is paused for the backoff period.
- Given a manual "Rescan now" (US-056), Then all cold repos are visited sequentially at >= 1 s apart with a cancellable progress notification; when the repo count is > 100 a confirmation shows the exact request count first.
- Given the settings are changed so that the planned load exceeds the budget, Then the existing budget warning uses the new formula `P x (W + H) + Cm + 40 > 600` (05 section 7.5).
- Given sign-out, pause (US-009) or loss of Workspace Trust, Then the sweep stops immediately.

### US-053 Merge sources, dedupe and role precedence (Must)
- Given a PR key `workspace/repo#id`, When it is reachable via several sources (explicit repo, authored query, reviewer query), Then it is shown once with a single role by precedence author > reviewer > participant, and its comments are fetched once per tick.
- Given an explicit repo contains an open PR where I am neither author nor reviewer, Then it is still not shown (relevance rule unchanged from the MVP).
- Given a PR stops being reachable through every source (closed, or I was removed as reviewer), Then it drops from the tree.

### US-054 Baseline and "new" semantics for discovered PRs (Must)
- Given a repo or workspace is visited for the first time (first run, mode switched to auto, new repo access), Then its existing PRs and their comments are baselined as read; no flood of "new" items or toasts (consistent with Q-10 and the MVP design).
- Given a repo already baselined, When I am later added as reviewer to an existing PR, Then the PR is new once and its pre-existing comments are baselined read (MVP rule kept, Q-11 addendum).
- Given a cold repo is first visited late in the initial sweep, Then PRs that existed before that visit are baselined and not notified (accepted limitation: documented in README and Q-30).
- Given notifications are enabled, Then toasts stay aggregated per poll (US-015) and sweep-found items are included in the same aggregate.

### US-055 Scopes, degradation and onboarding (Must)
- Given the token lacks `read:workspace:bitbucket`, When `/user/workspaces` answers 403, Then discovery degrades to explicit-only, one non-repeating notification names the missing scope with "Open token help" and "Use explicit only", and a status node shows "Discovery unavailable: missing scope".
- Given the token lacks `read:repository:bitbucket` (or the repo list answers 403), Then authored discovery keeps working and reviewer discovery for non-explicit repos is disabled with the same kind of notice.
- Given the sign-in prompt (US-001) and README, Then they list the extended scope set (05 section 7.6) and state that only read scopes are needed.
- Given authentication by an unsupported mechanism for the workspace PR endpoint (spec lists `api-token` only), Then a clear message is shown instead of a raw 401/403.
- Given the extension later gains scopes (user re-creates the token), Then a "Retry discovery" action or `bitbucket-pr.discovery.rescan` re-probes without a restart.

### US-056 Discovery status and rescan command (Should)
- Given discovery is active, Then the tree has a "Discovery" status node: workspaces count, repos count, hot count, last full sweep age, requests in the last hour (for example "3 workspaces, 142 repos, last full sweep 12 min ago, 310 req/h").
- Given I run `bitbucket-pr.discovery.rescan` or click the node action, Then the workspace and repo caches are refreshed and a full sweep is run per US-052 rules.
- Given `bitbucket-pr.showLog`, Then sweep progress and per-hour counts (no PR content) are logged (NFR-D6).

### US-057 Include/exclude workspaces and repositories (Should)
- Given `bitbucketPr.discovery.includeWorkspaces` (default `[]` = all) and `excludeWorkspaces`, `excludeRepositories` (`workspace/repo`, or `workspace/*`), Then excluded items receive no requests; exclude wins over include.
- Given an entry in `bitbucketPr.repositories` (explicit), Then it is never removed by the discovery filters (ASSUMPTION: the user typed it deliberately).
- Given the command `bitbucket-pr.discovery.chooseWorkspaces`, Then a multi-select quick pick shows the cached workspaces (with repo counts) and writes `includeWorkspaces` at user scope.
- Given these settings are in workspace-level settings of an untrusted workspace, Then they are ignored (NFR-D5).

### US-058 PRs where I participate (Could; blocked on S7/S8)
- Given S7 shows `participants` in the payload and S8 shows `participants.user.uuid` is filterable, When `includeRoles` contains `participant`, Then the sweep/hot filter becomes `reviewers.uuid=me OR participants.user.uuid=me` in the same single request (no extra cost), and PRs where I only commented/approved appear under a "Participating" group with role `participant`.
- Given the semantic of `participants` (does it include commenters, approvers, both?) `UNVERIFIED:`, Then the group label is chosen after S7 and the README states exactly what it covers.

### US-059 Mentions of me in tracked PRs (Could, limited)
- Given tracked PRs (author/reviewer/participant), When a new comment mentions me (mention markup syntax `UNVERIFIED:`), Then that comment is flagged "mentions you" in the tree and counted in the notification summary, at no extra request cost (comments are already fetched).
- Discovering PRs ONLY by mention is Won't for this phase: it would require fetching comments of every open PR in every repo (cost O(open PRs), exceeds the budget). Re-evaluate only if Bitbucket exposes a mentions/notifications API.

### US-060 Cheap change hints from repo `updated_on` (Could; blocked on S12)
- Given S12 shows repo `updated_on` moves when a PR branch is pushed, When the repo list is refreshed with `sort=-updated_on`, Then repos updated since the last visit are moved to the front of the sweep queue. It must never be used to skip a repo entirely (a reviewer being added does not push).

### US-061 Show why a PR is listed (Could)
- Given a PR node, Then its tooltip/description shows the role (author/reviewer/participant), the repo, and the source (explicit, authored query, sweep) to make discovery transparent.

### US-062 First-run discovery notice and cost estimate (Should)
- Given discovery is enabled for the first time (default `both` after upgrade, or switching from `explicit`), When workspaces and repos have been listed (cheap: about W + pages calls), Then ONE notification says "Found W workspaces and R repos. Reviewer discovery will use up to S requests/hour; a full pass takes about X minutes." with actions "Start", "Choose workspaces", "Use explicit only".
- Given I choose "Start" or dismiss, Then authored discovery runs at once (cheap) and the sweep starts only after "Start" (human in the loop on cost); "Use explicit only" sets `mode=explicit` at user scope.
- Given the notice was shown, Then it is never shown again unless the repo count changes by more than 50%.

### US-063 One discovering window at a time (Should)
- Given two VS Code windows are open, When both are signed in with discovery on, Then only the window holding a `globalState` lease (renewed each tick, expires after 3 ticks) runs the sweep and authored queries; the other shows the shared cached results or polls explicit repos only. Rationale: the 1,000/h budget is per user, not per window (05 section 2.1).
- Given the leader window closes, Then another takes over within 3 ticks.
- OPEN: Q-39 whether to share results through `globalState` or let followers just stay idle.

### E7 settings contract (extends US-032)

| Setting | Default | Notes |
|---------|---------|-------|
| `bitbucketPr.discovery.mode` | `both` | `explicit` / `auto` / `both` (US-047) |
| `bitbucketPr.discovery.includeWorkspaces` | `[]` | empty = all my workspaces; restricted in untrusted workspaces |
| `bitbucketPr.discovery.excludeWorkspaces` | `[]` | exclude wins |
| `bitbucketPr.discovery.excludeRepositories` | `[]` | `workspace/repo` or `workspace/*` |
| `bitbucketPr.discovery.maxRepositories` | 300 | safety cap, warns when hit |
| `bitbucketPr.discovery.repoListTtlHours` | 24 | workspace + repo list cache TTL |
| `bitbucketPr.discovery.sweepRequestsPerHour` | 200 | cold-repo sweep budget, floor 20 |
| `bitbucketPr.discovery.maxRequestsPerHour` | 600 | overall self-imposed budget (60% of 1,000), min 100 |
| `bitbucketPr.includeRoles` | `["author","reviewer"]` | existing; adds `participant` when US-058 ships |
Commands: `bitbucket-pr.discovery.rescan`, `bitbucket-pr.discovery.chooseWorkspaces`.

## MoSCoW summary

- Must (MVP, shipped): US-001, 002, 003, 005, 006, 007, 008, 010, 011, 012, 013, 014, 020, 021, 022, 023, 030, 031, 032
- Must (P1.2 auto-discovery): US-047, 048, 049, 050, 051, 052, 053, 054, 055
- Must (session picker, phase P1.3): US-064, 065, 066, 067 (save link), 068, 069, 070; US-025 is superseded by US-065
- Must (PR status dots, phase P1.4): US-071, 072, 073, 074, 075 (gated on spike S13), 076; authored-PR rules US-080, 081 (rule superseded by US-088), 082, 083 (gated on spike S14), 084; configurable merge-ready rule and notification (clarification 2026-12-01): US-088, 091, 092
- Must (attach comments to Claude, phase P1.5, added 2026-12-01): US-093, 094, 095 (count and clear), 096, 097, 098, 099 (clear), 101
- Should (attach comments): US-095 ("attach all unresolved"), US-099 ("Undo"), US-100; Could: US-102 (attached list node), custom preamble and `includeAuthorNames` of US-101, "edited since attached" hint of US-100; Won't (this iteration): US-103 (multi-PR into one session), US-104 (auto reply/resolve after fix; later phase with US-040/041/043)
- Must (start a NEW Claude session when none is linked, phase P1.6, added 2026-12-03): US-105, 106, 107, 108, 109 (warning; the confirmed checkout is Should), 110, 111 (open + "Link this session" prompt; the file discovery is Should), 112, 113, 115 (the one-session-per-PR rule), 116
- Should (new session): US-109 (confirmed checkout), US-111 (discovery heuristics beyond the plain prompt), US-114 (findability via seed marker), US-115 (explicit "Start a NEW session instead" command); Could: US-114 (`--name` flag, after S17); Won't (this iteration): US-117 (worktree per PR), US-118 (write the marker into the PR description)
- Should: US-009, 015, 016, 017, 024 (now only "Open Claude (continue)"; "start new" moved to US-105), 033 and, for E7, US-056, 057, 062, 063; for the picker, the "Link and open" button of US-067; for the dots, US-077, 078, 085; for the merge-ready rule, US-089 (per-repo overrides), US-090 (guided command)
- Could: US-004 (superseded by US-049), 018, 026 and, for E7, US-058, 059, 060, 061; for the picker, clipboard prefill (US-068), "Match on PR title" ranking hint (Q-46); for the dots, US-079 (activity-bar attention badge), US-086 (respect branch rules, gated on S15); the former US-087 toast is now Must as US-091
- Won't (dots): Merge button (US-087, belongs to US-045); any-of / group / team approvers (Q-76, Q-77); roll-up dots on group nodes (Q-63)
- Won't (this iteration): E6; discovery of PRs only by mention; MERGED/DECLINED PRs in discovery (OPEN only); PRs in workspaces I am not a member of without an explicit repo entry; webhooks.
