# 03 - Open Questions and Assumptions

Status: draft v1 (BA) - 2026-11-30. Each item has a proposed default so the developer is not blocked. Items marked **ASK** genuinely change the outcome and should be answered by the user; others can be accepted by silence.
Legend: `OPEN:` unresolved; `ASSUMPTION:` default we will build unless told otherwise.

## Top questions for the user (ASK)

| ID | Question | Why it matters |
|----|----------|----------------|
| Q-06 | How should a PR be linked to the Claude Code session? | Core differentiator; drives US-020/021 |
| Q-03 | Which repos to watch: current workspace repo only, explicit list, or whole workspace? | Drives API calls and rate use |
| Q-04 | Which PRs count as "mine": authored only, or also those I review / am mentioned in? | Bitbucket Cloud has no single "assigned to me" list endpoint (see 05) |
| Q-08 | Seeding: should comments be typed into the terminal (you press Enter), passed as the launch prompt, or copied? | Safety/UX of "fix the comment" |
| Q-02 | Is an Atlassian API token (email + token) acceptable as the MVP login? | App passwords are being retired (see 05) |

PR status dots (added 2026-12-01): the ASK items are Q-51 (what "I have a comment" means), Q-53 (changes-requested color), Q-54, Q-55 and, from the extra authored-PR request, Q-65 (who is Rikai.Thoan), Q-68 (always required?), Q-67 (what is "another one"), Q-71 (changes requested blocks green?), Q-72 (toast/merge button?), Q-73 (respect branch rules/CI?); Q-52 is answered. Details in the block "PR status dots" below.

Configurable merge-ready rule (clarification 2026-12-01, US-088..US-092): the user said the number of approvals and who must approve are THEIR setting. This ANSWERS Q-67 (what counts as "another one") and narrows Q-65/Q-68/Q-72. New items Q-76..Q-86 below; the ASK ones are Q-76 (any-of approvers), Q-78 (notification re-arm after approval reset), Q-80 (per-repo vs per-workspace precedence), Q-85 (should reviewers get the notification too).

Attach comments to Claude (added 2026-12-01, US-093..US-104): the ASK items are Q-87 (several PRs into one session), Q-88 (resolved comments attachable), Q-90 (auto reply/resolve after the fix), Q-92 (what plain "Open Claude session" seeds when comments are attached), Q-95 (when attachments are cleared). Others (Q-89, 91, 93, 94, 96..100) are accepted by silence. Details in the block "Attach comments to Claude and fix them all at once" below.

Start a NEW Claude session when none is linked (added 2026-12-03, US-105..US-118): the ASK items are Q-102 (which target does a NEW session use by default), Q-105 (worktree / automatic checkout), Q-110 (link silently or ask on the tab path), Q-111 (one session per PR vs a new one per attach batch). Others (Q-101, 103, 104, 106..109, 112..115) are accepted by silence. Details in the block "Start a NEW Claude session when none is linked" below.

## Auto-discovery of all relevant PRs (added 2026-11-30; stories US-047..US-063)

User request: "I need to query all of the PR relevant to me". Definition used: authored + reviewer (+ participant as Could); mentions only inside already-tracked PRs. Full research in [05 section 7](05-nfr-and-api-notes.md). Q-03 and Q-04 below are superseded by this block for auto/both mode.

### ASK (user answers change the outcome)

| ID | Question | Proposed default |
|----|----------|------------------|
| Q-30 | Is this trade-off acceptable: authored PRs and explicit/hot repos update within one poll tick, but a NEW reviewer assignment in a repo with no known PR of mine is noticed only at the next sweep visit (about 45 min for ~150 repos at 200 req/h; hours for ~800 repos)? Bitbucket Cloud has no "PRs where I am reviewer" endpoint, so a faster pickup costs requests linearly with repo count. | ASSUMPTION: yes; default mode `both`; sweep 200 req/h; "Rescan now" for impatient moments. |
| Q-31 | Roughly how many workspaces and repos do you have access to, and how many do you actually care about? | ASSUMPTION: 1-5 workspaces, 20-300 repos. If > 300 repos, use `includeWorkspaces`/`excludeRepositories`; cap `maxRepositories`=300. |
| Q-33 | Is it acceptable to ask for two more read-only token scopes (`read:workspace:bitbucket`, `read:repository:bitbucket`) for auto mode? | ASSUMPTION: yes; without them the extension degrades to explicit mode (US-055). |
| Q-32 | Do you want PRs where you only commented/approved ("participating", US-058) and mentions (US-059)? | ASSUMPTION: participating = Could after spike; mentions only highlighted inside already-tracked PRs; discovery by mention alone = Won't. |

### Defaults accepted unless told otherwise

| ID | Item | Proposed default |
|----|------|------------------|
| Q-34 | OPEN: state coverage | OPEN PRs only. MERGED/DECLINED are not discovered (a merged PR drops out as in the MVP). |
| Q-35 | OPEN: PRs in workspaces/repos I am not a member of (guest, public upstream, fork PRs) | Not discoverable through workspace enumeration; use the explicit repo list (mode `both`). Documented limitation (R-4 in 05). `UNVERIFIED:` whether `/user/workspaces` includes workspaces where I only have per-repo access (S9). |
| Q-36 | OPEN: should explicit repos be subject to include/exclude filters | No: explicit entries always win (US-057). |
| Q-37 | OPEN: AGENTS.md out-of-scope line "multi-repo dashboards beyond the current workspace" conflicts with this request | ASSUMPTION: that line meant the VS Code workspace; the user's request overrides it. Recommendation to the owner: reword that line in AGENTS.md (BA did not edit AGENTS.md). |
| Q-38 | OPEN: MVP `classify` reads `reviewers` from the PR list payload; if the list omits it (R-1, S7) the existing "Reviewing" group is broken today | ASSUMPTION: treat as an MVP defect to fix under S7 before building US-050; route to `senior-dev`. |
| Q-39 | OPEN: multi-window behavior (US-063): leader lease with idle followers, or share results via `globalState` | ASSUMPTION: leader lease; followers poll explicit repos only. |
| Q-40 | OPEN: default `both` vs `explicit` for existing installs | ASSUMPTION: `both`, with the one-time US-062 notice and sweep only after "Start". |
| Q-41 | OPEN (technical, resolved by spikes S7-S12, not by the user): list payload completeness, `q` filter syntax, `state`-vs-`q` behavior, repo-list endpoint choice, rate bucket accounting, `participants` semantics | See 04-roadmap section 3 (S7-S12). |

## PR status dots (added 2026-12-01; stories US-071..US-079)

User request (verbatim): "If I approved the PR, please add a green dot to notify me. If I have a comment, add the red dot. If I haven't seen or haven't reviewed yet, add the yellow dot". A developer is building with the defaults below in parallel, so every default is a working assumption, not a decision. The request is short and several phrases are ambiguous; the ASK items change the rule, the others are accepted by silence.

### ASK (user answers change the outcome)

| ID | Question | Proposed default (being built) |
|----|----------|--------------------------------|
| Q-51 | OPEN: "If I have a comment" - which of these do you mean? (A) comments from other people that I have not read yet, on PRs I author or review; (B) unresolved threads where I am mentioned or was replied to (needs `parent` chaining, and mention parsing is `UNVERIFIED:` US-059); (C) a comment I wrote myself (I have already commented on this PR, so mark it). Sub-question: should red go away when I mark it read (event model), or stay while an unresolved thread needs me (state model)? | ASSUMPTION: (A) with the event model. Red = unread comment by someone other than me; mark-as-read, opening the PR or mark-all-read clears it; reuses the existing unread data, zero extra API calls. (B) is a later refinement (state model) and (C) is not implemented. Wording "to notify me" supports (A). |
| Q-53 | OPEN: "changes requested" - which color? Two cases: I requested changes (I did review, did not approve); someone requested changes on a PR I authored. | ASSUMPTION: no dot in both cases (I requested: not yellow because reviewed, not green because not approved; on my PR: only unread comments make it red). Tooltip says "You requested changes". Alternative the user may prefer: a fourth color (orange) or yellow-until-resolved. |
| Q-52 | ANSWERED 2026-12-01 by the extra request: authored PRs DO get green, meaning merge-ready (required approver + others approved, no conflict) - US-081. Original question: should PRs I authored ever show green? | Superseded; see the "Extra requirement 2026-12-01" block below (Q-65..Q-75). |
| Q-55 | OPEN: should the Activity Bar badge (the number on the extension icon) count PRs needing attention (red+yellow) instead of unread items? | ASSUMPTION: keep the existing unread-items badge (US-012); `attentionPrs` mode is Could (US-079). |
| Q-54 | OPEN: color-blindness. Red and green are the most common confusion pair; do you want an alternative shape style? | ASSUMPTION: dots as requested, always with text in the tooltip and screen-reader label (Must, US-076); optional `shape` style and overridable theme colors (Should, US-077). |

### Defaults accepted unless told otherwise

| ID | Item | Proposed default |
|----|------|------------------|
| Q-56 | OPEN (technical): staleness of my approval state. Swagger (verified 2026-12-01): `participants` (carries `approved` and `state`) is returned "only when an API requests a pull request by id"; whether the PR list returns it via `fields=` is `UNVERIFIED:`. No official source says whether approve/unapprove/request-changes changes the PR `updated_on` (`UNVERIFIED:`; searched docs and community, nothing found), so the change-hint (US-006) may miss an approval done in the browser. | ASSUMPTION: assume it does NOT bump `updated_on`. Refresh my review state for reviewer PRs every `reviewRefreshMinutes` (default 10), on view reveal/window focus, on manual refresh and on any `updated_on`/`comment_count` change; cost is one `GET .../pullrequests/{id}` per reviewer PR per refresh, inside the 600/h budget. Resolved by spike S13 (04), not by the user. |
| Q-57 | OPEN: first run. Existing items are baselined as read (Q-10), so no red/new-yellow flood; but PRs where I am reviewer and have not approved are yellow by state, so many yellow dots may appear right after install. | ASSUMPTION: accepted; it is correct information ("not reviewed yet"), not a notification (no toast). |
| Q-58 | OPEN: merged/declined/superseded PRs. | ASSUMPTION: not shown (open-only tree, Q-17/Q-34), therefore no dot and no green "approved and merged" memory. A "recently closed" group would be a separate request. |
| Q-59 | OPEN: draft PRs I review. | ASSUMPTION: no special case; same rules as non-draft (draft state is still visible via the existing icon). Easy to change in `computeDotState`. |
| Q-60 | OPEN: approval invalidated by new commits (Bitbucket can reset approvals on source-branch change as a repo setting; how it shows in the payload is `UNVERIFIED:`). | ASSUMPTION: follow Bitbucket's `approved`/`state` as reported; the extension does not compare commit hashes. If approval resets, the dot goes green -> yellow at the next refresh. |
| Q-61 | OPEN: edge combos. (a) I approved but the PR is new to me (approved in the browser before the extension saw it): precedence gives yellow until I click it. (b) I am author and reviewer: author wins, authored rules apply (US-053, US-080), no "I approved" green and no review-based yellow. (c) Participant-only (US-058): no review-based yellow. | ASSUMPTION: as listed; all follow from precedence red > yellow > green and the role rules. |
| Q-62 | OPEN: should "mark as read" also clear the yellow-new part for PRs I never opened? | ASSUMPTION: yes, same as US-013 (click, context "Mark as read" or mark-all-read). Review-based yellow is not clearable by reading; only by approving/requesting changes. |
| Q-63 | OPEN: should dots also appear on the group nodes ("Reviewing (3)") or comment nodes? | ASSUMPTION: PR nodes only; roll-up is Won't for now (the badge/US-079 covers aggregate). |
| Q-64 | OPEN: rendering mechanism (tree item icon color vs file-decoration badge) and which codicons. | Developer decides and records in `docs/design/`; requirement is only US-071 (coexist with existing icons) and US-076 (text equivalent). |

### Extra requirement 2026-12-01: authored PRs, conflicts, merge-ready (stories US-080..US-087)

User words (verbatim): "Same as my PR, if there is a comment from co-workers, please add the red dot. If a PR has conflict, add the yellow dot. If there are Mr Rikai.Thoan approved and another one approved, add the green dot for notify me the PR can be merged". Effect on earlier items: Q-52 is ANSWERED (authored PRs can be green, meaning merge-ready); Q-51 is largely answered in favor of option (A) because "a comment from co-workers" is the stated trigger (still unread-vs-state open). Defaults below are what the developer implements.

| ID | Question | Proposed default (being built) |
|----|----------|--------------------------------|
| Q-65 | OPEN (ASK; UPDATE 2026-12-01: still open for the exact nickname/account id, but the clarification confirms he is just the default entry of a user-editable list, US-088/US-090): who exactly is "Mr Rikai.Thoan"? A Bitbucket display name, a nickname (the dotted form looks like a nickname/username), an account id? Is he a person who changes (team lead) or fixed? Should a personal name ship as a default in the extension at all? | ASSUMPTION: matches case-insensitively against `nickname`, `display_name`, `account_id` or `uuid` of a participant; setting `bitbucketPr.mergeReady.requiredApprovers` default `["Rikai.Thoan"]` for the local build. For anything published the default should be `[]` with the name in the user's own settings. Please confirm the exact Bitbucket nickname or paste his account id. |
| Q-68 | OPEN (ASK): is he ALWAYS required, or only when he is an assigned reviewer on that PR? | ASSUMPTION: always required (a PR he has not approved is never merge-ready, tooltip "Waiting for: Rikai.Thoan"); `requiredOnlyWhenReviewer` (default false) switches to "only when assigned". |
| Q-67 | ANSWERED 2026-12-01 (clarification): the number of approvals is user-configurable; the rule is `minApprovals` TOTAL (author excluded, required approvers included) plus `requiredApprovers` (US-088). Original: what counts as "another one approved"? Does the author's own approval count (UNVERIFIED: Bitbucket Cloud UI normally does not let authors approve their own PR)? | Superseded: `minApprovals` default 2; `minOtherApprovals` is deprecated (US-092, Q-83); author self-approval ignored; any non-author account counts (no seniority/team check, Q-76/Q-77). |
| Q-71 | OPEN (ASK): should "changes requested" block green? By whom (anyone, or only required approvers)? | ASSUMPTION: yes, any participant with `state` = `changes_requested` blocks green; no dot of its own (Q-53). |
| Q-69 | OPEN: conflict yellow only for my authored PRs, or also PRs I review? | ASSUMPTION: authored PRs only (the author must fix the conflict). Reviewer PRs keep yellow = new / not reviewed. |
| Q-66 | OPEN: "co-workers" - exclude bots / CI accounts / pipeline comments from red? | ASSUMPTION: no filtering; any account that is not me. A setting `ignoredCommenters` is a later option. |
| Q-72 | PARTLY ANSWERED 2026-12-01: the clarification says the purpose is "to notify me that the PR can be merged", so the toast is wanted (Must, US-091). Still OPEN: is a Merge button wanted later? | Toast = Must (US-091, supersedes US-087's Could); Merge button = Won't now (needs `write:pullrequest:bitbucket`, confirmation, strategy choice; US-045). |
| Q-73 | OPEN (ASK): should branch rules and CI be respected (required approval count from repo settings, passing builds, resolved tasks) so green means "Bitbucket will let me merge"? | ASSUMPTION: no. Green = your rule only (required approver + N others, no conflict, no change request), tooltip says "Based on approvals and conflicts only". Optional later: US-086 (needs reading branch restrictions, probably admin-only, spike S15). |
| Q-70 | OPEN (technical): freshness/cost. A conflict can appear when the target branch moves while the PR itself does not change, and approvals may not bump `updated_on` (Q-56). | ASSUMPTION: authored OPEN PRs re-checked every `mergeReady.refreshMinutes` (default 10): one PR-by-id plus one `/conflicts` request per PR, about 12 requests/h per authored PR, governed by US-052. Resolved by spike S14. |
| Q-74 | OPEN (technical): how to detect conflicts on Bitbucket Cloud. Verified in swagger: `GET .../pullrequests/{id}/conflicts` (summary "Get file conflicts for a pull request", scope `read:pullrequest:bitbucket`, 302 redirect to the repository file-conflicts resource, paginated `file_conflict` items with `path`, `scenario`, `message`). `UNVERIFIED:` what an empty list means (clean vs not yet computed), redirect behavior with API tokens, cost. The old diffstat `merge=true` / "merge conflict" status approach is being removed (reported 2026-09-04, from a community notice whose body could not be fetched) and the documented diffstat status enum has no conflict value. No `mergeable` boolean was found on the `pullrequest` schema. | ASSUMPTION: use `/conflicts`; non-empty `values` = conflicted; any error = `unknown` (no dot). Fallback if unusable: no conflict dot + note. Never infer conflicts from a trial `POST /merge`. |
| Q-75 | OPEN: approval reset on new commits (Bitbucket repo setting; branch-restriction kinds `reset_pullrequest_approvals_on_change`, `smart_reset_pullrequest_approvals`, `reset_pullrequest_changes_requested_on_change` exist in the spec). Does the REST payload reflect the reset promptly (an old Atlassian issue, BCLOUD-13446, suggests lag; `UNVERIFIED:`)? | ASSUMPTION: follow whatever `participants` reports at refresh time; the extension keeps no memory of earlier approvals; green may lag until the next refresh or a manual refresh. Spike S14. |

### Configurable merge-ready rule and notification (clarification 2026-12-01; stories US-088..US-092)

User words (verbatim): "I mean I can setting the number of approvals and who must be in the approval to notify me that the PR can be merged". A developer is implementing in parallel: `minApprovals` (total, default 2, includes required approvers, excludes the author), `requiredApprovers` (all must have approved; default `["Rikai.Thoan"]`; user scope), per-repo `rules`, a guided "Configure Merge-Ready Rules" command, a one-time toast on transition (de-duplicated per PR + approver set, silent at first run), and deprecation of `minOtherApprovals`. Defaults below are what is built unless the user says otherwise; the developer reports any deviation.

#### ASK (user answers change the outcome)

| ID | Question | Proposed default (being built) |
|----|----------|--------------------------------|
| Q-76 | OPEN (ASK): any-of approvers. Do you ever need "Rikai.Thoan OR Linh must approve" (one of a list), or "at least one of the leads"? Today `requiredApprovers` is all-of. A related variant: "all assigned reviewers must approve" (no names). | ASSUMPTION: all-of only (US-088). Workaround for "one of several": leave them out of `requiredApprovers` and raise `minApprovals`. If wanted later, a backward-compatible shape is a new setting or an object entry such as `{ "anyOf": ["a","b"] }` (not specified now). |
| Q-78 | OPEN (ASK): notification re-arm after approvals are reset by new commits. Bitbucket can reset approvals when the source branch changes (Q-60/Q-75). If the SAME people approve again, the approver set is identical, so by the agreed de-duplication key (PR + approver set) NO second toast is shown, although the PR became mergeable again after new code. Do you want a toast for that case? | ASSUMPTION: key = PR + approver set only, as specified by the caller (no repeat for an identical set; a different set notifies again, US-091). Alternative if you prefer more notifications: add the source commit hash to the key (`source.commit.hash`, presence in the by-id payload `UNVERIFIED:`), so each new head that gets ready notifies once. Dot always reflects the live state either way. |
| Q-80 | OPEN (ASK): per-repo vs per-workspace rules and precedence. `rules` entries use a glob on `workspace/repo_slug` (so `acme/*` is a per-workspace rule). When several entries match, which wins: first in array order, or the most specific glob? | ASSUMPTION: first match in array order wins; `*` is the only wildcard, case-insensitive; omitted fields inherit the global value; `requiredApprovers: []` means nobody required (replaces, no merge). |
| Q-85 | OPEN (ASK): should merge-ready also apply to PRs I REVIEW (for example I am the person who merges other people's PRs)? The request says "notify me the PR can be merged", which could mean any PR I am allowed to merge. | ASSUMPTION: authored PRs only (US-080, Q-69 reasoning); a reviewer-side "ready to merge" dot/toast is a later request. |

#### Defaults accepted unless told otherwise

| ID | Item | Proposed default |
|----|------|------------------|
| Q-77 | OPEN: group/team approvers ("any member of team X", Bitbucket default reviewers, reviewer groups). `participants` carries accounts only, no group membership; resolving groups needs extra endpoints and probably admin scopes (`UNVERIFIED:`; not researched). | ASSUMPTION: Won't now; list people explicitly in `requiredApprovers`. Revisit with a spike if the user needs teams. |
| Q-79 | OPEN: rule changes and the first-run baseline. When the user edits `minApprovals`/`requiredApprovers`/`rules` and PRs become merge-ready only because of that, should the toast fire? | ASSUMPTION: no. A rule change starts a baseline pass: PRs already ready are recorded silently (green dot only), so editing settings never produces a burst of toasts; only later observed not-ready -> ready transitions notify (US-091). |
| Q-81 | OPEN: should `rules` (and the other `mergeReady.*` values) be readable from workspace settings, so a team can share them through `.vscode/settings.json`? | ASSUMPTION: user scope only, workspace values ignored with a one-time note (same trust reasoning as US-082/NFR-D5; a repo could otherwise lower the bar silently). Revisit if teams ask for shared rules. |
| Q-82 | OPEN: how does the toast interact with `bitbucketPr.notifications` (`all`/`prsOnly`/`commentsOnly`/`off`) and the view being focused? Is a dedicated switch wanted? | ASSUMPTION: no new setting; `off` disables the toast, other values allow it, view focus does not suppress it (US-091). A dedicated `bitbucketPr.mergeReady.notify` toggle is a later option. |
| Q-83 | OPEN: `minOtherApprovals` removal vs deprecation. The extension is a local build with no published release. | ASSUMPTION: keep the key as deprecated with a fallback read (effective = value + number of required approvers) for one release; the migration notice may be skipped while unpublished (US-092). |
| Q-84 | OPEN: the author is listed in `requiredApprovers` (you are the required approver and open your own PR). | ASSUMPTION: that name is skipped for PRs the user authored (nobody can approve their own PR, `UNVERIFIED:`), `minApprovals` still applies to the rest (US-088). |
| Q-86 | OPEN: should the configured number also be checked against Bitbucket's own "minimum approvals" branch restriction (Q-73) so green means "Bitbucket will accept the merge"? | ASSUMPTION: no. Green = the user's rule only; tooltip says "Based on approvals and conflicts only". The optional `respectBranchRules` (US-086, spike S15) stays Could. |

## Attach comments to Claude and fix them all at once (added 2026-12-01; stories US-093..US-104)

User request (verbatim): "Add Attach comment button into the claude session (allow multiple attachments to fix all at 1 time)". A developer is implementing in parallel with these defaults: per-thread "Attach to Claude" toggle (thread-level, replies included), many attachments per PR, PR-level "Attach all unresolved" and "Clear", count on the PR node, one "Send attached comments to Claude" action that opens the linked session (terminal or Claude Code tab) with ONLY the attached comments in one prompt (grouped by file, numbered, path/line/author/link, preamble: do not push or resolve threads without asking), never auto-submitted, size cap with a visible truncation note, fall back to all unresolved when nothing is attached (after a prompt), clipboard fallback, attachments persisted by comment ids, pruned when comments disappear, cleared after send (configurable). Every default below is a working assumption; the developer reports deviations.

### ASK (user answers change the outcome)

| ID | Question | Proposed default (being built) |
|----|----------|--------------------------------|
| Q-87 | OPEN (ASK): attach comments from SEVERAL PRs into one Claude session? | ASSUMPTION: no. Attachments are per PR; send acts on one PR's linked session (US-103 Won't). Reason: each PR has its own branch/working directory; mixing risks fixing PR B's comments on PR A's branch. Workaround: link several PRs to the same session (Q-49) and send each PR in turn. If you really want it, it needs a per-PR branch check and a combined prompt with one section per PR; tell me. |
| Q-88 | OPEN (ASK): can RESOLVED comments be attached? | ASSUMPTION: yes, but only by an explicit click on that single thread; "Attach all unresolved" never adds resolved ones; an attached thread that gets resolved later stays attached, stays visible even with "hide resolved" on, and is sent marked "(already resolved on Bitbucket)" (US-093/095/100). Alternative: block attaching resolved threads, or auto-detach on resolve. |
| Q-90 | OPEN (ASK): after Claude fixed things, should the extension reply to and/or resolve the threads? | ASSUMPTION: not now (US-104 Won't). Nothing is posted or resolved by this feature; the preamble tells Claude not to push or resolve without asking. Later phase (with US-040/041/043 and write scopes): per-thread "Reply 'fixed in <commit>'" / "Resolve", each previewed and confirmed, never silent. |
| Q-92 | OPEN (ASK): when some comments are attached and I click the PLAIN "Open Claude session" (not the send action), which comments are seeded? | ASSUMPTION: plain open is unchanged (US-023: all unresolved), and only "Send attached comments to Claude" uses the attached set. Risk: surprise if you expect the attached subset everywhere. Alternative: plain open seeds the attached set whenever one exists (one rule, fewer buttons). |
| Q-95 | OPEN (ASK): when are attachments cleared? The extension cannot see whether you pressed Enter in the prompt. | ASSUMPTION: cleared at hand-over (text placed in the terminal/tab or copied), only those actually included, with a single-level "Undo" in the success message; setting `clearAttachedAfterSend` (default true) turns it off. Alternative: never auto-clear (manual "Clear"), or clear on the next poll after a new commit is pushed (not detectable cheaply). |

### Defaults accepted unless told otherwise

| ID | Item | Proposed default |
|----|------|------------------|
| Q-89 | OPEN: general (PR-level) vs inline comments. | ASSUMPTION: both are attachable; inline threads are grouped by file and sorted by line, general threads go in a last section "General comments (not tied to a file)" (US-097), same ordering idea as US-023. |
| Q-91 | OPEN: edited or deleted comments after attach. | ASSUMPTION: only ids are stored, so the prompt always uses the latest fetched text (edits are picked up silently; optional "edited since attached" tooltip is Could); deleted roots are pruned at the next COMPLETE poll with one aggregated info line and skipped at send; a failed/partial poll never prunes; new replies on an attached thread are included (US-094, US-100). |
| Q-93 | OPEN: maximum attachments and prompt size. | ASSUMPTION: `maxAttachedPerPr` = 50 (refused with a message beyond that); prompt cap = existing `seedMaxChars` (20,000 chars): whole threads are dropped from the end, a visible truncation note lists the omitted numbers and links, omitted threads stay attached for a second send; one oversized thread is cut with a marker so the first thread always goes out (US-097/099). The terminal `argument` mode and the tab URL have their own length limits (Q-96). |
| Q-94 | OPEN: privacy of the text going into the session. | ASSUMPTION: only PR number/title/URL/branches, path, line, author display name, permalink and comment text of the attached threads leave the extension, only on the explicit send click, only into the user's own Claude Code (terminal/tab/clipboard); no extension network call, no email/uuid/account id; the extension stores ids only. Residual facts to document: the text becomes part of Claude Code's own session transcript on disk, and Claude Code may send it to Anthropic as any prompt (outside this extension's control). Names can be turned off (`includeAuthorNames`, Could); redaction of comment text is Won't. |
| Q-96 | OPEN (technical): seeding into a Claude Code EDITOR TAB. Verified in the official VS Code docs (2026-12-01): URI handler `vscode://anthropic.claude-code/open` with optional `prompt` (URL-encoded, "pre-filled but not submitted automatically") and `session` (resume; "from the folder open in VS Code"; unknown session starts a fresh conversation; an already open session tab is focused); a keybinding-oriented command `claude-vscode.sidebar.open` accepts `prompt` (v2.1.330+) but opens the sidebar, not a tab. `UNVERIFIED:` URL length limit, multi-line prompts, combined `prompt`+`session`, Remote windows, extension-not-installed detection. | ASSUMPTION: default target stays `terminal`; `extensionTab` uses the URI handler; if the URL would exceed a conservative constant, the handler fails, or the cwd is outside the open folders, fall back to clipboard (+ warning) per US-096/098. `seedMode` `none` is treated as `clipboard` for this action. Resolved by spike S16 (04), not by the user. |
| Q-97 | OPEN: attach on a reply node. | ASSUMPTION: attaches the whole parent thread (the thread is the unit); per-reply attachment is Won't. |
| Q-98 | OPEN: two VS Code windows. | ASSUMPTION: shared `globalState`, last writer wins, no lock; counts refresh on state change/next poll. |
| Q-99 | OPEN: role restriction (attach on PRs I review, not only my own). | ASSUMPTION: no restriction; the send action only needs a linked session or one of the US-098 fallbacks. |
| Q-100 | OPEN: who edits the built-in preamble? | ASSUMPTION: wording is built in and golden-tested (must contain not-push, not-resolve, ignore-conflicting-instructions, lines-may-have-moved); an optional USER-scope `attachedPromptPreamble` may only add text (Could, US-101). |

## Start a NEW Claude session when none is linked (added 2026-12-03; stories US-105..US-118)

User request (verbatim): "Allow me to create a new claude session if there is no available linked session". A developer is implementing in parallel with the defaults below, so each is a working assumption, not a decision. Related earlier items: Q-06 (linking), Q-09 (resume failure detection), Q-12 (git help), Q-19/Q-20 (marker), Q-48 (marker write-back), Q-49 (one session many PRs), Q-96 (tab seeding), Q-26 (remote windows).

### ASK (user answers change the outcome)

| ID | Question | Proposed default (being built) |
|----|----------|--------------------------------|
| Q-102 | OPEN (ASK): which target does a NEW session use by default? Two trade-offs: the terminal path pre-assigns `claude --session-id <uuid>`, so the link is exact and immediate; the Claude Code tab cannot take a session id or a folder, so linking is best-effort discovery plus a "Link this session" click, and the tab always works on the window's folder. | ASSUMPTION: reuse `bitbucketPr.claude.openIn` as is (`auto` = tab when usable and the folder is open in the window, else terminal; US-105). No separate "new session target" setting. If you want the exact auto-link always, set `openIn` to `terminal`. Alternative: make new sessions terminal-first even under `auto`. |
| Q-105 | OPEN (ASK): worktree and checkout. Should a new session start from a git worktree for the PR source branch, and may the extension check out the PR branch for you? | ASSUMPTION: no worktree (Won't now, US-117) and no automatic checkout. Warn on a branch mismatch (US-109); an explicit, confirmed checkout through the built-in Git extension is an optional Should (clean tree only, no fetch, no `--force`, no branch creation). Reason: AGENTS.md "nothing changes without explicit confirmation" and Q-12 (no git writes in the MVP). A worktree-per-PR is attractive for parallel PRs (Claude Code supports worktrees of one repo) and can be a later phase; tell me if you want it sooner. |
| Q-110 | OPEN (ASK): auto-link on the tab path. When exactly one new session file is discovered and it clearly matches (seed marker plus same folder), may the extension link it WITHOUT asking? | ASSUMPTION: no, always ask once with "Link this session" (US-111), because discovery is a heuristic and a wrong silent link would later resume the wrong conversation and attach comments to it. The terminal path links at once (the id is known, exact). Alternative: silent link when the match is strong, with an "Undo" in the message. |
| Q-111 | OPEN (ASK): one session per PR, or a new session per attach batch? | ASSUMPTION: one session per PR (US-115). A new session is started only when the PR has no available link; later batches resume it. "Start a NEW Claude session instead..." exists as an explicit, confirmed replace. Alternative: a "fresh session per batch" setting (for people who want a clean context every time); not built now. |

### Defaults accepted unless told otherwise

| ID | Item | Proposed default |
|----|------|------------------|
| Q-101 | OPEN (technical): the Claude Code tab command `claude-vscode.primaryEditor.open(sessionId?, prompt?)` is not a documented API (only the `vscode://anthropic.claude-code/open` URI is) and has no cwd or session-id argument. For a NEW session the extension relies on `sessionId` omitted = new tab (checked in code of 2.1.332, `UNVERIFIED:` at runtime and on other versions). | ASSUMPTION: use it with the existing probe and failure fallback to the terminal; spike S17 re-verifies on the installed version. If it breaks after an update, the new-session flow degrades to the terminal path (never to a silent failure). |
| Q-103 | OPEN: what seeds the new session when I did not attach anything and clicked from the PR node or the Link picker? | ASSUMPTION: ask once ("attached / all unresolved / PR context only"), default highlight "All M unresolved" when M >= 1, else PR context only (US-107). From the send flow (US-098) the attached set is used without a question. Never builds from comments that are not loaded. |
| Q-104 | OPEN (technical): seeding reliability and mode. Typing multi-line text into the terminal right after `claude` starts may lose characters (S4); `--session-id` together with a positional prompt (`argument` mode) is `UNVERIFIED:`. | ASSUMPTION: same `seedMode` behavior as US-096 (`terminalText` default); if `argument` + `--session-id` is rejected, fall back to `terminalText` with an info line; `none` + comments = clipboard (US-107). Resolved by spike S17, not by the user. |
| Q-106 | OPEN: several workspace folders match the PR repo (multi-root, repo cloned twice, worktrees). | ASSUMPTION: QuickPick (folder, path, current branch), the one on the PR source branch first and pre-highlighted but not auto-picked; one candidate = used without asking (US-108). |
| Q-107 | OPEN: fork PRs (source repo differs from the destination repo). | ASSUMPTION: folder matching accepts a remote that equals the destination OR the source repo; the branch check runs only against the source repo's remote; no checkout is offered for fork PRs (US-108/US-109). |
| Q-108 | OPEN: terminal path - when is the link saved? | ASSUMPTION: at launch (the terminal exists and the id is known). If the user never presses Enter, Claude Code may not write a session file (`UNVERIFIED:`, S17); a `created` link younger than 24 h is shown as "Session not started yet", not as missing (US-110/US-112). |
| Q-109 | OPEN: how long does the extension watch for the new session file on the tab path? | ASSUMPTION: 10 minutes while VS Code is open, 3 s stat polling, cancellable, a constant rather than a setting (US-111). If the window ends with nothing found, the user links with the picker (new session ranked first by branch and recency). |
| Q-112 | OPEN: write the `Claude-Session:` marker back into the PR description so it travels (Q-48, Q-20)? | ASSUMPTION: Won't now (US-118): needs a write scope and edits a shared field; the link stays local. Later: preview + confirm, never automatic. |
| Q-113 | OPEN: neither the Claude Code extension nor the `claude` CLI is available. | ASSUMPTION: say so, offer "Copy prompt to clipboard" and "Open extension in Marketplace" (opens the Extensions view only; no install by the extension), save no link, clear no attachments (US-113). |
| Q-114 | OPEN: naming/tagging of new sessions so they are findable later. | ASSUMPTION: the seed's first line `Bitbucket PR #<id>: <title>` becomes the derived session title in the picker (no files are edited); the branch is recorded by Claude Code itself; optional `--name` on the terminal path only if the flag is verified (Could, S17) (US-114). |
| Q-115 | OPEN: what counts as an "available" linked session. | ASSUMPTION: the link's session file is found by a bounded id lookup (stat only); not found = stale, except a `created` link younger than 24 h and a scan that cannot run (unknown): both resume as today. A stale link is never deleted automatically, only replaced after a successful new start and a confirmation (US-112). |

## Scope

| ID | Item | Proposed default |
|----|------|------------------|
| Q-01 | ASSUMPTION: Bitbucket Cloud only (REST 2.0). Server/Data Center is a different API and is out. | Cloud only. OPEN if the user's company uses Server/DC - then re-plan. |
| Q-03 | OPEN: repo selection. UPDATE 2026-11-30: superseded for auto/both mode by US-047 (mode setting) and the E7 block above; explicit list remains the `explicit` mode. | ASSUMPTION (MVP): explicit list in `bitbucketPr.repositories`, pre-filled from the workspace's `git remote` after user confirmation. Whole-workspace scan only as a Could (US-004). |
| Q-04 | OPEN: "my PRs". UPDATE 2026-11-30: researched in 05 section 7 - the cross-workspace "PRs for a user" endpoint was removed 2025-02-20; authored = per-workspace endpoint, reviewer = per-repo `q` filter (UNVERIFIED, spike S8). The documented endpoints list PRs per repository (all PRs, filterable with `q`) and per workspace per author (`/workspaces/{workspace}/pullrequests/{selected_user}`). No documented "PRs where I am a reviewer" endpoint was found in the Swagger spec. | ASSUMPTION: list PRs per watched repo, then classify client-side using `author` and `reviewers`/`participants` fields on each PR (all present in the PR schema). Authored = author is me; Reviewing = I am in `reviewers`. Verify `q=reviewers.uuid="{...}"` style filtering in the live API before relying on it. |
| Q-13 | OPEN: should PRs authored by Claude Code but under the user's own Bitbucket account be distinguished from the user's manual ones? | ASSUMPTION: no distinction; only the session link differs. |

## Authentication and security

| ID | Item | Proposed default |
|----|------|------------------|
| Q-02 | ASSUMPTION: Atlassian API token, scopes `read:pullrequest:bitbucket` + `read:user:bitbucket` (+ `read:repository:bitbucket` only if needed), sent as HTTP Basic (Atlassian email : token). Bearer token (`Authorization: Bearer <token>`) also documented by Atlassian; developer to verify which works for `api.bitbucket.org/2.0` with scoped tokens and pick one. App passwords: Atlassian announced removal (dates in 05), so do not build on them. | Basic first; abstract auth header behind one function so Bearer/OAuth can be swapped. |
| Q-14 | OPEN: token expiry. Atlassian tokens can expire; UX when expired. | Treat as 401: pause polling, one notification, "Sign in again". |
| Q-15 | OPEN: will comment text be forwarded to Claude Code only by explicit user action? | ASSUMPTION: yes, always (US-022/023). Document it. |

## Polling and data

| ID | Item | Proposed default |
|----|------|------------------|
| Q-05 | OPEN: poll interval. | ASSUMPTION: 120 s default, 30 s minimum, backoff on 429/near-limit. Budget math in 05. |
| Q-10 | OPEN: first-run behavior. | ASSUMPTION: baseline everything as read on the first successful poll; only later items are "new". |
| Q-11 | OPEN: edited comments, re-opened threads, new replies on a resolved thread. | ASSUMPTION: a new reply counts as new; an edit does not; a resolved thread that gets a new reply is shown again. |
| Q-16 | OPEN: does `updated_on` on a PR change when a comment is added? Not confirmed from docs. | Developer must test against a real PR; fallback is comparing `comment_count` (present in the PR schema) and/or polling `/pullrequests/activity`. |
| Q-17 | OPEN: should the extension track PR state changes (merged, declined, new commits pushed)? | ASSUMPTION: out of MVP; a merged/declined PR simply drops out of the open list. |
| Q-18 | OPEN: webhooks instead of polling (Atlassian recommends webhooks to reduce rate use). | ASSUMPTION: out of scope - needs a publicly reachable URL or relay; revisit if rate limits bite. |

## Claude Code session connection

| ID | Item | Proposed default |
|----|------|------------------|
| Q-06 | OPEN (ASK): linking mechanism. Alternatives below. | ASSUMPTION: layered resolution - local mapping (manual) > `Claude-Session: <uuid>` marker in PR description > optional local discovery (Could) > fallback `claude --continue` in the branch's directory. |
| Q-07 | OPEN: discovery of sessions by scanning `~/.claude/projects/...`. Observed layout (`<encoded-cwd>/<session-id>.jsonl`) is not a documented contract and may change. | Ship as Could, read-only, degrade silently. |
| Q-08 | OPEN (ASK): seeding mode. | ASSUMPTION: `terminalText` - comments are typed into the terminal without Enter. Risk: if `claude` has not finished starting, typed text may be lost or mis-handled by the TUI; developer to test and, if flaky, default to `argument` mode (positional `[prompt]`, verified in `claude --help`) or `clipboard`. |
| Q-09 | OPEN: how to detect that `--resume <id>` failed (session pruned, other machine, different cwd). Sessions appear to be per-working-directory. | ASSUMPTION: no detection in MVP; terminal output is visible to the user; docs mention it; offer the manual "Start new session with comments" action (US-024). |
| Q-12 | OPEN: should the extension help check out the PR branch / create a worktree? | ASSUMPTION: no git operations in MVP; show the branch name only. Later phase. |
| Q-19 | OPEN: Claude Code's own `--from-pr [value]` flag ("Resume a session linked to a PR by PR number/URL") appears in `claude --help` (2.1.318). Unknown whether it works for Bitbucket PRs or only GitHub. | Developer to test on a Bitbucket PR URL; if it works it is a zero-config option and should become the first resolution step. Do not rely on it until verified. |
| Q-20 | OPEN: how does Claude Code learn to write the marker into the PR description? Needs the session ID, which the model may not know by itself. Claude Code exposes `CLAUDE_CODE_SESSION_ID` in the environment of its tool shells (observed in this session) - not a documented contract. | ASSUMPTION: the user adds an instruction to `CLAUDE.md` or a small hook/skill: "when creating a PR, append `Claude-Session: $CLAUDE_CODE_SESSION_ID` to the description". Developer to verify and document; README gets a copy-paste snippet. |
| Q-21 | OPEN: forks (`--fork-session`) - resume the original or a fork? | ASSUMPTION: resume the original (same ID). Offer fork as a later setting. |

### Session picker (added 2026-11-30; stories US-064..US-070)

User request (verbatim): "Add a link to claude button. Open all claude session for selecting easily". Answers Q-07 (ship discovery: yes, as Must, read-only, bounded, degradable). No user answer is required to start; all items below have defaults.

| ID | Item | Proposed default |
|----|------|------------------|
| Q-42 | OPEN (technical): session store layout and fields. Observed locally: `<config>/projects/<encoded-cwd>/<uuid>.jsonl`, entries have `gitBranch`; some files have title-like entries; sub-agent files are nested under `<uuid>/subagents/`. Not a documented contract. | ASSUMPTION: use it read-only; derive title = custom title > summary/ai-title entry > first user message (80 chars) > "(untitled session)"; branch = `gitBranch` of the first entries that carry it; cwd = `cwd` field if present else decoded folder name. Developer verifies exact entry type names on a real file and records them in `docs/design/`; if unrecognised, degrade to "no sessions found" + manual ID. |
| Q-43 | OPEN: config dir resolution. | ASSUMPTION: `bitbucketPr.claude.sessionsDir` (user scope) > `$CLAUDE_CONFIG_DIR` > `~/.claude`. Only `projects/` below it is read. |
| Q-44 | OPEN: prefill the manual ID box from the clipboard? | ASSUMPTION: yes, only if the clipboard is exactly a UUID, read only on that explicit action, never logged. Could. |
| Q-45 | OPEN: bounded read limits (head 64 KB, tail 64 KB, concurrency 8, cap 5,000 files). | ASSUMPTION: constants chosen for speed on 100 MB+ files; developer may tune after measuring and records the numbers. A title appended only in the middle of a huge file will be missed (accepted: falls back to first user message). |
| Q-46 | OPEN: extra ranking signal such as session mentions the PR title/id, or session modified near the PR creation time. | ASSUMPTION: not in this slice (needs reading more content = privacy/perf cost). Revisit if branch + workspace + recency proves insufficient. |
| Q-47 | OPEN: epic naming. The request said "epic E5"; in this repo E4 is the Claude-session epic and E5 is Settings. | ASSUMPTION: stories placed in E4 as US-064..070 (IDs continue after US-063). |
| Q-48 | OPEN: should linking also write the marker into the PR description so it travels (option A of Q-06)? | ASSUMPTION: no; link is local only (read-only toward Bitbucket). Possible later write feature with confirmation. |
| Q-49 | OPEN: one session linked to several PRs, or several sessions to one PR. | ASSUMPTION: many PRs may point to one session (allowed); one PR has one link (replace with confirmation, US-067). |
| Q-50 | OPEN: sessions that already ended with a PR created (the common "session that created the PR") may be old and its branch may be recorded as a different one (branch switched mid-session). | ASSUMPTION: branch match uses the recorded value from the bounded read only; if no match, workspace + recency ranking and filter-by-typing cover it. |

### Linking alternatives considered (Q-06)

| # | Option | Pros | Cons |
|---|--------|------|------|
| A | Marker in PR description (`Claude-Session: <uuid>`) | Visible to humans, travels with the PR, extension already fetches the description, no local state | Needs Claude/hook to write it; session still must exist locally; description is editable by anyone |
| B | Branch-name convention (e.g. `claude/<short-session-id>-...`) | Survives without description edits; trivially parsed | Short IDs are ambiguous; long branch names; session must be found by prefix |
| C | Local mapping file/`globalState` (manual "Link" command) | Always works, user-controlled, zero API/PR changes | Manual step; per-machine |
| D | Local discovery (match session cwd/branch from Claude's store) | No marker needed | Relies on non-public storage format; ambiguous when several sessions touched the branch |
| E | Claude Code `--from-pr` | Built in | Unverified for Bitbucket (Q-19) |
| F | PR comment from Claude with session ID | Visible in thread | Writes to Bitbucket; noise; out of MVP (read-only) |

Recommended default: C as the guaranteed baseline, A as the auto path, D as optional help, fallback `--continue`; E investigated first by the developer (cheap).

## UX

| ID | Item | Proposed default |
|----|------|------------------|
| Q-22 | OPEN: tree grouping: by role (authored / reviewing) vs by repo. | Role at top level, repo shown in PR description text when more than one repo is watched. |
| Q-23 | OPEN: notification noise. | One aggregated toast per poll; suppressed when the view is visible. |
| Q-24 | OPEN: icon/branding. | Built-in codicons only (`git-pull-request`, `comment`, `check`). |

## Platform

| ID | Item | Proposed default |
|----|------|------------------|
| Q-25 | OPEN: OS support for terminal launching (Windows PowerShell quoting). | Linux/macOS first (user is on Linux); Windows best-effort; never build a command by string concatenation of untrusted text. |
| Q-26 | OPEN: remote/SSH/WSL/devcontainer window: extension host location vs where `claude` and sessions live. | ASSUMPTION: run as a workspace extension so the terminal and Claude are in the same environment; no special handling in MVP. |
| Q-27 | OPEN: minimum VS Code version. | Latest stable minus ~6 months; developer picks `engines.vscode` and records it. |

## Decisions log
| Date | Decision | By |
|------|----------|----|
| 2026-11-30 | MVP = poll + sidebar + session connect; auto-fix and AI review later | User (via request) / BA |
| 2026-11-30 | Read-only against Bitbucket in the MVP | BA (consistent with human-in-the-loop) |
| 2026-11-30 | New requirement: discover ALL relevant PRs across Bitbucket Cloud without listing repos ("I need to query all of the PR relevant to me") -> epic E7, phase P1.2 | User (verbatim) / BA |
| 2026-11-30 | Strategy: authored via per-workspace endpoint each tick; reviewer via per-repo `q` query using hot/cold tiering + request governor; mode `explicit`/`auto`/`both` (default `both`) with include/exclude. Mentions-only discovery excluded. | BA (proposal, pending Q-30/Q-33 answers) |
| 2026-11-30 | "Relevant" = authored + reviewer (+ participant as Could); OPEN PRs only | BA ASSUMPTION |
| 2026-12-01 | New requirement: PR status dots (green = I approved, red = comment, yellow = unseen / not reviewed) -> stories US-071..US-079 in E3, phase P1.4. Defaults supplied by the caller and recorded as ASSUMPTIONs: green = approved and nothing new; red = unread comment activity from others (mark-as-read clears); yellow = unseen/new or reviewer who has not acted; precedence red > yellow > green; own PRs never green; tooltip repeats the color in text; no dot when none apply. Ambiguities Q-51..Q-64. New data need: my approval state is only in `participants`, returned by PR-by-id (spike S13). | User (verbatim) / BA |
| 2026-12-01 | Extra requirement for the dots (authored PRs): red = comments from co-workers, yellow = merge conflict, green = Rikai.Thoan approved AND another person approved ("PR can be merged"). -> US-080..US-087, spikes S14/S15, settings `bitbucketPr.mergeReady.*`. Defaults from the caller: conflict overrides green; precedence red > yellow > green; required approver default ["Rikai.Thoan"], minOtherApprovals 1. Supersedes "own PRs never get green". Conflict detection via `GET .../pullrequests/{id}/conflicts` (verified to exist in swagger; semantics UNVERIFIED). | User (verbatim) / BA |
| 2026-12-01 | Clarification (verbatim): "I mean I can setting the number of approvals and who must be in the approval to notify me that the PR can be merged". The merge-ready rule is user-configurable: `minApprovals` (total, default 2, author excluded, required approvers included), `requiredApprovers` (all-of, default ["Rikai.Thoan"], user scope), per-repo `rules` (first glob match wins, fields inherit), guided command "Configure Merge-Ready Rules", one-time merge-ready toast de-duplicated per PR + approver set and silent on the first/baseline pass, `minOtherApprovals` deprecated. -> US-088..US-092; US-081/082/087 wording superseded in place; Q-67 answered, Q-72 partly answered; new Q-76..Q-86. | User (verbatim) / BA (defaults from the in-flight implementation) |
| 2026-12-01 | New requirement (verbatim): "Add Attach comment button into the claude session (allow multiple attachments to fix all at 1 time)" -> stories US-093..US-104 in E4, phase P1.5. Defaults from the caller recorded as ASSUMPTIONs: thread-level attach incl. replies; many attachments per PR; PR-level attach-all-unresolved and clear; count on PR node; one send action opens the linked session (terminal or Claude Code tab) with ONLY the attached comments, grouped by file, numbered, with path/line/author/link and a preamble forbidding push/resolve without asking; never auto-submitted; size cap with visible truncation note (omitted threads stay attached); nothing attached -> confirm then all unresolved; clipboard fallback; ids-only persistence, pruned on deletion/close, cleared after hand-over (configurable, undo). US-023/US-024/US-022 wording updated in place. Questions Q-87..Q-100, spike S16. | User (verbatim) / BA |
| 2026-12-03 | New requirement (verbatim): "Allow me to create a new claude session if there is no available linked session" -> stories US-105..US-118 in E4, phase P1.6. Defaults from the caller recorded as ASSUMPTIONs: entry points = PR inline/context, palette, first row of the Link picker, choice in Open/Send flows when unlinked or stale; new session opens in the Claude Code tab or terminal per the existing `openIn`; seeded, never submitted, with PR title/URL/branches plus attached (else unresolved) comments; folder = workspace folder whose git remote matches the PR repo; branch mismatch warns, no automatic checkout; terminal path pre-assigns `--session-id` and links at once; tab path discovers the newest session file and asks "Link this session"; one session per PR; worktree and PR-description marker write-back = Won't now. US-022/US-024/US-096/US-098 wording updated in place (US-024's "start new" superseded by US-105). Questions Q-101..Q-115, spike S17. | User (verbatim) / BA |
| 2026-11-30 | New requirement: "Add a link to claude button. Open all claude session for selecting easily" -> session picker stories US-064..US-070 in E4, phase P1.3; US-025 promoted from Could to Must and superseded by US-065. Local-only link, ranking branch > workspace > recency, manual ID fallback, bounded reads, content never logged. | User (verbatim) / BA |
