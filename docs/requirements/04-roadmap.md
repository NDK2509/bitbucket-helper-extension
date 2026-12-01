# 04 - Roadmap and Developer Brief

Status: draft v1 (BA) - 2026-11-30. Stories are in [02-user-stories](02-user-stories.md); API facts in [05-nfr-and-api-notes](05-nfr-and-api-notes.md); open items in [03-open-questions](03-open-questions.md).

## 1. Phases

| Phase | Theme | Stories | Outcome |
|-------|-------|---------|---------|
| P0 | Spikes (de-risk) | see section 3 | Facts verified; notes in `docs/design/` |
| **P1 = MVP** | Poll + sidebar + session connect (read-only Bitbucket) | E1, E2, E3 (Must), E4 (Must), E5 (Must) | The success criteria in 01-vision section 10 |
| P1.1 | MVP polish | Should stories: US-009, 015, 016, 017, 024, 033 | Quieter, filterable, fallback launch |
| **P1.2** | Auto-discovery of all relevant PRs (epic E7, added 2026-11-30) | US-047..055 (Must), 056/057/062/063 (Should), 058..061 (Could) | PRs I authored/review found across all my workspaces without listing repos; see sections 3 (spikes S7-S12) and 3a (build order) |
| **P1.3** | Claude session picker (added 2026-11-30): "Link to Claude session" button + QuickPick of all local sessions | US-064..070 (Must; "Link and open" Should); supersedes US-025 | Link a PR to its session in two clicks; see section 3b |
| **P1.4** | PR status dots (added 2026-12-01): green / red / yellow on PR nodes, incl. authored-PR rules (co-worker comments, conflicts, merge-ready) | US-071..076, 080..084, 088, 091, 092 (Must); 077, 078, 085, 089, 090 (Should); 079, 086 (Could); 087 reduced to "Won't: Merge button" | At-a-glance "where am I needed / what can I merge"; configurable merge-ready rule + toast (clarification 2026-12-01); see sections 3c (spikes S13-S15), 3d (build order) and 3e (configurable rule) |
| P2 | Act on comments | US-040..042 (reply, resolve, inline Comments API) | Close the loop in the editor, with confirmation |
| P3 | Auto-fix | US-043 | Diff preview + apply on approval |
| P4 | AI review of others' PRs | US-044 | Optional, user-triggered |
| Later | Server/DC, OAuth, webhooks, approve/merge | US-045/046, Q-18 | Only if needed |

## 2. MVP build order (for `senior-dev`)

Build one story at a time, in this order. After each story: lint + build + tests pass, then write a report in `docs/dev-reports/` (one file per task; what was done, files touched, decisions, deviations, tests, known gaps, open questions routed back to BA).

| # | Story | Depends on | Done when (headline) |
|---|-------|-----------|----------------------|
| 0 | Project scaffold: TypeScript, esbuild bundle, lint, test runner, `package.json` contributes (view container, view, commands `bitbucket-pr.*`, settings `bitbucketPr.*`), activation on view/command | - | Extension loads in Extension Development Host; empty view with welcome text |
| 1 | US-001 Store credentials (`signIn`/`signOut`, SecretStorage) | 0 | Token never visible in settings/logs |
| 2 | US-002 Validate connection (`GET /user`) | 1 | "Signed in as ..." or specific error |
| 3 | US-032 + US-003 Settings contract and repo selection (incl. `git remote` suggestion) | 0 | Repos list drives everything below |
| 4 | API client: auth header, pagination via `next`, timeout, 401/403/429/5xx mapping, rate-limit header parsing (US-008 groundwork) | 1 | Unit tested with mocked HTTP |
| 5 | US-030 State store (`globalState`, versioned): seen PRs, comments, read flags, last poll time | 0 | Survives restart; prune logic |
| 6 | US-006 Incremental fetch + diffing -> produces "new" events | 4, 5 | Test: first poll baselines; later comment becomes new once |
| 7 | US-005 Poll scheduler (interval, no overlap, clamp) + US-007 manual refresh + US-008 backoff | 6 | Timers cleaned on deactivate |
| 8 | US-010 PR tree (groups, PR nodes, counts, welcome states) | 6 | Shows PRs for configured repos |
| 9 | US-011 Comment threads under PRs (inline vs general, resolved dim, deleted hidden) | 8 | Matches 05 section 3.1 mapping |
| 10 | US-012 + US-013 Unread markers, badge, mark read / mark all read | 5, 9 | Badge count correct, persists |
| 11 | US-014 Open in Bitbucket (PR, comment) | 9 | Opens `links.html.href` |
| 12 | US-031 Error/offline nodes + output channel (no secrets) | 7 | Each failure class has a node + action |
| 13 | US-020 Manual link/unlink session (globalState) | 8 | Link icon on PR node |
| 14 | US-021 Parse `Claude-Session:` marker from PR description (after spike S3 fixes the field name) | 13 | Manual link wins over description link |
| 15 | US-023 Prompt builder (pure function, size cap, ordering, hostile-text tests) | 9 | Golden tests |
| 16 | US-022 Open session in terminal (`claude --resume <id>`, cwd, reuse terminal, missing-binary and missing-dir handling) with seed modes per Q-08 | 13, 15 | Works on Linux; never uses bypass flags |
| 17 | MVP acceptance pass against 01-vision section 10 + README (setup, token scopes, CLAUDE.md snippet for the marker, privacy note) | all | Dev report lists each Must story with evidence |

Then P1.1 in this order: US-015 (notifications), US-017, US-016, US-009, US-024, US-033; Could items only if time remains: US-018, US-025/026, US-004.

## 3. P0 spikes (do first, each <= half a day, record results in `docs/design/spikes.md`)

| ID | Question | Resolves |
|----|----------|----------|
| S1 | Against a real repo: does PR `updated_on` change when a comment is added? Does `sort=-updated_on` and `q=updated_on > ...` work on the PR list? Is `comment_count` reliable? | Q-16, 05 section 2.3 |
| S2 | Does scoped API token auth work with Basic (email:token) and/or Bearer on `api.bitbucket.org/2.0`? What is the minimal scope set for list PRs + comments + `/user`? | Q-02, NFR-S2 |
| S3 | Inspect a real PR JSON: which field holds the description; does the list payload include it; are other users' `pending` comments returned; `pagelen` max for PRs and comments; does `fields=` work? | 05 sections 3.2, 3.1, 2.4 |
| S4 | Terminal launch: does typing the seeded text via `terminal.sendText(text, false)` right after launching `claude --resume <id>` land reliably in the TUI input? If not, which of `argument` / `clipboard` becomes the default? Test multi-line text. | Q-08 |
| S5 | Does `claude --from-pr <bitbucket PR URL>` resolve a session for a Bitbucket PR? Can a CLAUDE.md instruction reliably make Claude write `Claude-Session: $CLAUDE_CODE_SESSION_ID` into a PR description? | Q-19, Q-20 |
| S6 | Does `claude --resume <id>` need the same cwd as the original session? Behavior when the id is unknown. | Q-09, US-022 |

If a spike contradicts a story, the developer routes the gap back to `ba` (do not silently change scope).

### P1.2 spikes (auto-discovery; need a real account with >= 2 workspaces if possible; record in `docs/design/spikes.md`)

| ID | Question | Resolves | Gate |
|----|----------|----------|------|
| S7 | On a real repo and on the workspace-authored endpoint: does the PR list payload contain populated `reviewers` and `participants`? Does `fields=+values.reviewers,+values.participants` add them? What do `participants[].role` / `approved` mean (are plain commenters included)? | R-1, Q-38, Q-41, US-050, US-058; also tells whether the shipped MVP "Reviewing" group works | Blocks US-050 |
| S8 | Does `q=reviewers.uuid="{uuid}"` filter on `GET /repositories/{ws}/{repo}/pullrequests`? With `state="OPEN" AND ...`? Is the `state` param ignored when `q` is present? Does `participants.user.uuid` work and can two conditions be OR-ed? URL-encoding of braces and quotes. | R-2, US-050, US-058 | Blocks US-050 |
| S9 | `GET /user/workspaces` (Basic and Bearer, minimum scopes, page size, does it include workspaces where I only have per-repo access?); `GET /user/workspaces/{ws}/permissions/repositories` as non-admin (shape, `pagelen` max, `fields=`, public repos, count vs UI); compare with `GET /repositories/{ws}?role=member`. | US-048, US-051, Q-35, 05 section 7.2 | Blocks US-051 choice |
| S10 | Rate accounting: do `/user/*` and `/workspaces/*` calls share the 1,000/h bucket with `/repositories/*`? Count 50 calls of each kind and watch for `X-RateLimit-*` headers (only on scaled endpoints) or 429. | R-3, NFR-D1 | Tunes defaults only |
| S11 | Authored endpoint: is `pagelen` > 50 accepted, does `q` work, does it include PRs into repos where I only have read access, do fork PRs appear? | US-049 | Non-blocking |
| S12 | Does repo `updated_on` change on branch push / PR creation / reviewer change? Is `sort=-updated_on` accepted on the repo list endpoint? | US-060 | Could only |

## 3a. P1.2 build order for `senior-dev` (auto-discovery)

Same working rules as section 4 (one story at a time; lint + build + tests green; one report per task in `docs/dev-reports/`; read-only toward Bitbucket; no commit/push unless asked). Read first: 05 section 7, 02 epic E7, 03 E7 block. MVP slice = steps 1-6 (authored PRs across all workspaces, no sweep): cheap (W requests/tick) and independent of the unverified reviewer behavior.

| # | Story | Depends on | Done when (headline) |
|---|-------|-----------|----------------------|
| 0 | Spikes S7, S8 (gating), S9, S10 (as far as credentials allow). If S7 shows the list omits `reviewers`, FIRST fix the MVP classification (Q-38) with `fields=+values.reviewers` or the verified alternative | - | Results in `docs/design/spikes.md`; MVP "Reviewing" group verified or fixed |
| 1 | Refactor poll input: `PollEngine` takes PR **sources** (explicit repo, workspace-authored, repo-reviewer) instead of only a repo list; key `workspace/repo#id`, dedupe and role precedence (US-053) | MVP | Existing 146 tests still pass; new dedupe tests |
| 2 | US-047 settings contract + mode switch (manifest, `config/parse.ts`, manifest test) | 1 | `explicit` reproduces MVP behavior byte-for-byte in tests |
| 3 | US-048 workspace list + cache (identifiers only, TTL) with US-055 scope degradation for 403 | 2 | Mocked-HTTP tests for 200/401/403/empty |
| 4 | US-049 authored PRs per workspace into the standard pipeline; US-054 per-workspace baseline | 1, 3 | Authored PRs of a second workspace appear; first run is baselined |
| 5 | US-062 first-run notice (authored runs at once, sweep waits for "Start") and README scope table / sign-in prompt update (US-055) | 4 | Notice shown once; scopes documented |
| 6 | **Ship gate A**: acceptance for authored discovery on a real account; dev report | 1-5 | Evidence per story |
| 7 | US-051 repo enumeration + cache + `maxRepositories` cap + fallback endpoint (per S9) | 3 | Repo cache persisted (ids only) |
| 8 | US-052 governor: rolling request counter, priorities, sweep cursor persisted, interval stretch, new budget-guard formula | 7 | Fake-timer tests: budget never exceeded; sweep yields first |
| 9 | US-050 reviewer query (filter per S8, fallback chain, hot/cold promotion, negative cache) with US-054 per-repo baseline | 0 (S7/S8), 8 | Reviewer PR in a cold repo appears within one sweep; hot repo within one tick |
| 10 | US-057 include/exclude + `chooseWorkspaces` quick pick | 7 | Excluded items get zero requests (test) |
| 11 | US-056 discovery status node, `discovery.rescan`, log lines | 8 | Status shows counts and req/h |
| 12 | US-063 leader lease for multi-window | 8 | Only one window sweeps |
| 13 | **Ship gate B**: acceptance (medium account scenario from 05 section 7.5 stays <= 600 req/h); dev report; README | all | Evidence table |
| later | Could: US-058 (after S7/S8), US-059, US-061, US-060 (after S12) | 13 | - |

Acceptance for the epic (headline): signed in with the extended scopes and `mode=both` with an empty repo list, within one poll an authored PR in any of my workspaces appears; within one sweep period a PR where I was added as reviewer in any accessible repo appears; the extension's own requests stay at or under the configured budget (visible in the Discovery node and log); switching to `explicit` stops all discovery traffic.

## 3b. P1.3 build order for `senior-dev` (Claude session picker)

Independent of E7 (no Bitbucket calls); depends only on the shipped US-020 link storage and tree. Same working rules as section 4. Read first: 02 section "Session picker", 03 block "Session picker" (Q-42..Q-50). First verify the real session file layout (title entry names, `gitBranch`, `cwd`) on a local sample and record it in `docs/design/`.

| # | Story | Depends on | Done when (headline) |
|---|-------|-----------|----------------------|
| 1 | US-065 + US-070 core: session scanner (config dir resolution, top-level `*.jsonl` only, bounded head/tail read, concurrency, cap, cancellation, skip corrupt) as pure/testable module | US-020 | Fixture tests incl. 200 MB sparse file; no whole-file read |
| 2 | US-066 ranking (`rankSessions`) + UUID validation helper | 1 | Unit tests: branch > workspace > recency; dedupe |
| 3 | US-064 button + command `bitbucket-pr.claude.linkSession` (inline + context menu, palette PR pick) + manifest test | 2 | Button on PR nodes only |
| 4 | US-065/066/068 QuickPick: busy state, groups, filter, manual ID item, empty/failed states | 3 | Works with zero sessions |
| 5 | US-067 save link (replace confirmation, cwd resolution) ; US-069 tooltip, linked/missing icon, unlink | 4 | Link persists across restart |
| 6 | US-067 "Link and open" item button (Should) reusing US-022 | 5 | Terminal opens with `--resume` |
| 7 | Acceptance pass for US-064..070, README paragraph (what is read, nothing leaves the machine), dev report | all | Evidence table incl. perf numbers |

MVP slice of P1.3 = steps 1-5. Acceptance (headline): with at least two local sessions, I click the link button on a PR, see the session whose branch equals the PR source branch first, select it, and the PR node shows it as linked; with no sessions I can still paste an ID; session content never appears in logs.

## 3c. P1.4 spikes (PR status dots; record in `docs/design/spikes.md`)

| ID | Question | Resolves | Gate |
|----|----------|----------|------|
| S13 | On a real PR where I am reviewer: does `GET .../pullrequests/{id}` return `participants` with my `approved`/`state`? Does the list endpoint with `fields=+values.participants` return them? Approve, unapprove and request-changes in the browser: does PR `updated_on` change each time (compare before/after)? Which `account` fields (`nickname`, `display_name`, `account_id`, `uuid`) are present on `participants[].user`? | Q-56, US-075, 05 section 8 | Blocks US-072/US-074 review-state and US-081 data source (not the red dot) |
| S14 | `GET .../pullrequests/{id}/conflicts` on a conflicted PR and a clean PR: redirect handling with API-token auth, response body, meaning of empty `values`, latency, rate-limit bucket. Does it change when only the destination branch moves (PR `updated_on` unchanged)? With "reset approvals on change" enabled, how soon does `participants` reflect a reset? Is the extra scope needed? | Q-70, Q-74, Q-75, US-083, US-084 | Blocks US-083 |
| S15 | `GET .../branch-restrictions` as a non-admin (403?), shape of the approvals / builds restrictions, `GET .../pullrequests/{id}/statuses` shape. | Q-73, US-086 | Could only |

If S13 or S14 contradicts a story (for example no usable conflict endpoint), route back to `ba`; do not silently change scope.

## 3d. P1.4 build order for `senior-dev` (PR status dots)

Same rules as section 4 (one story at a time; lint + build + tests green; one report per task in `docs/dev-reports/`; read-only toward Bitbucket; no commit/push unless asked). The developer is already implementing with the defaults recorded in 02 (section "PR status dots") and 03 (Q-51..Q-75); steps 1-3 match that work, steps 4-6 are the data-heavy parts.

| # | Story | Depends on | Done when (headline) |
|---|-------|-----------|----------------------|
| 0 | Spikes S13 and S14 (as far as credentials allow) | - | Facts in `docs/design/spikes.md` |
| 1 | US-071 + US-076: pure `computeDotState`, tree rendering, tooltip text `<Color> dot - <reason>`, `accessibilityInformation`, theme colors | existing unread model (US-012) | Truth-table tests; dot coexists with link/draft icons |
| 2 | US-073 red (unread comments by others; authored and reviewer PRs) and US-074 yellow for the new flag | 1 | Mark-as-read clears; no extra requests |
| 3 | US-077 settings `statusDots.enabled`/`style` (Should) and US-079 badge mode (Could) | 1 | Manifest test |
| 4 | US-075 review state fetch: participants by id for reviewer PRs, refresh triggers, failure -> `unknown`, governor priority; then US-072 green and review-based yellow | 1, S13 | Fake-timer tests; unknown never shows green |
| 5 | US-083 conflict check (`/conflicts`, redirect to same host only, `unknown` on any error) + US-084 refresh/cost for authored PRs | 1, S14 | Yellow on a conflicted authored PR; no dot for reviewer PRs |
| 6 | US-082 + US-081 + US-080: `isMergeReady`, settings `mergeReady.*`, green for authored PRs, conflict overrides green, red overrides both | 4, 5 | Fixture tests per US-082; tooltip says what is missing |
| 7 | US-085 changes-requested blocks green; US-078 edge states (Should) | 6 | Tests |
| 8 | Acceptance pass for US-071..087 on a real account, README paragraph (what each dot means, scopes, refresh latency, "approvals made in the browser can take up to N minutes"), dev report with evidence | all | Evidence table incl. extra requests/hour measured |
| 9 | Configurable merge-ready rule, toast, per-repo rules, guided command: see section 3e (US-088..US-092; the former Could "US-087 toast" is now Must as US-091) | 6 | See 3e |
| later | Could: US-086 (after S15) | 8 | - |

MVP slice of P1.4 = steps 1-2 (red + new-yellow, no new API calls) then 4-6 (needs S13/S14). Acceptance (headline): a co-worker's new comment makes my PR red until marked read; a PR I review and have not approved is yellow and turns green after I approve in the browser (within the refresh interval or on manual refresh); my authored PR with a conflict is yellow even when approved; my authored PR approved by Rikai.Thoan and one other, with no conflict, no unread comment and no change request, is green; every dot has its text equivalent in the tooltip; request count stays inside the budget.

## 3e. P1.4 addendum: configurable merge-ready rule (clarification 2026-12-01)

Read first: 02 section "Configurable merge-ready rule" (US-088..US-092), 03 block with Q-76..Q-86. The developer is already building most of this in parallel; the table is the expected order and acceptance, and doubles as a review checklist. It reuses the participants/conflict data of steps 4-6 in 3d (no new API calls, no new scopes).

| # | Story | Depends on | Done when (headline) |
|---|-------|-----------|----------------------|
| 1 | US-088 `minApprovals` + `requiredApprovers` in `config/parse.ts` and a pure `isMergeReady` with the edge table; tooltip progress text ("Approvals 1 of 2; waiting for ...") | 3d step 6 | Edge-table tests green; author never counted; required approvers counted; rule with no condition = disabled |
| 2 | US-092 deprecate `minOtherApprovals` (manifest `deprecationMessage`, fallback formula, precedence of the new key) | 1 | Migration fixture table; manifest test |
| 3 | US-091 transition detection + de-duplicated toast (`globalState` keys PR + approver set, baseline pass, unknown handling, pruning) | 1 | First run silent; same set never repeats; changed set notifies; aggregated toast with Show / Open in Bitbucket |
| 4 | US-089 per-repo `rules` (`resolveMergeReadyRule`, glob, inheritance, malformed entries skipped, user scope only) | 1 | Resolution fixtures; tooltip names rule origin |
| 5 | US-090 guided command "Configure Merge-Ready Rules" (QuickPick/InputBox flow, validation, confirmation summary, writes user settings only) | 1, 4 | Cancel writes nothing; warning when `minApprovals` < number of required approvers |
| 6 | Acceptance pass: with `minApprovals` 2 and `requiredApprovers` ["Rikai.Thoan"] my authored PR turns green and one toast appears when Rikai.Thoan and one other approved (no conflict, no unread comment); changing to 3 turns it off; a repo override of 1 turns it on for that repo only; restart and re-poll show no second toast; README paragraph (settings, per-repo rules, toast rules); dev report | all | Evidence table |

MVP slice of this addendum = steps 1-3 (rule, deprecation, toast). Steps 4-5 are Should and can ship one iteration later. Open questions that may still change behavior: Q-76 (any-of), Q-78 (re-arm after reset), Q-80 (precedence), Q-85 (reviewer-side notification).

## 4. Developer brief - what to read and how to report

1. Read in order: `AGENTS.md`, 01-vision, 02-user-stories (MVP Must stories), 05-nfr-and-api-notes, 03-open-questions (use the stated ASSUMPTION defaults unless the user answered otherwise; the top questions are listed at the head of that file).
2. Conventions: command IDs `bitbucket-pr.*`, settings `bitbucketPr.*`, Conventional Commits, do not commit/push/publish unless asked.
3. Read-only against Bitbucket in the MVP: no POST/PUT/DELETE calls.
4. Reporting (the user explicitly asked that the developer reports what it did): after each task write `docs/dev-reports/<NN>-<short-name>.md` containing: story IDs covered, what was built, files changed, how verified (commands run and results), deviations from the stories and why, spike findings, known gaps/limitations, new open questions for `ba`. Keep a running index in `docs/dev-reports/README.md` only if the user asks for one (otherwise a plain list in each report's header is enough).
5. Design notes (architecture, module layout, decisions) go in `docs/design/`.

## 5. Risks

| Risk | Impact | Mitigation |
|------|--------|-----------|
| Rate limit (baseline 1,000 req/hour/user for repo endpoints) | Missed updates, 429 | Incremental fetch, default 120 s, budget guard, backoff, near-limit header |
| PR `updated_on` does not reflect comments | Extra calls per poll | Spike S1; use `comment_count` or the activity endpoint |
| Claude session storage / env var not a public contract | Discovery breaks after updates | Manual link is the baseline; discovery optional and degradable |
| Session not resumable (other cwd/machine/pruned) | Link leads nowhere | Store cwd; fallback `--continue` / new session with seeded comments |
| Typed seed text lost by the TUI | Poor UX | Spike S4; alternate seed modes |
| Prompt injection via PR comments | Claude acts on hostile text | User-triggered only, review before Enter, no bypass flags, never auto-send, document |
| App-password retirement / token changes | Auth failure | API token auth abstracted; clear re-sign-in UX |
| Two windows polling | Double traffic | Accept in MVP; lock later (now US-063 for discovery) |
| Reviewer discovery needs one request per repo (no Cloud endpoint) | Budget blown for large accounts; slow pickup in cold repos | Hot/cold tiering, governor, caps, include/exclude (US-050/052/057) |
| `q=reviewers.uuid` or list payload `reviewers` unverified; MVP "Reviewing" may be empty today | Wrong or missing reviewer PRs | Spikes S7/S8 gate US-050; step 0 of section 3a |
| Cross-workspace endpoints were removed (2025-02-20 user PRs; EOL 2026-04-14 for repo/workspace lists) | Designs relying on them fail | Only workspace-scoped endpoints used (05 section 7.1) |
| Extra token scopes | Existing tokens get 403 in auto mode | US-055 degradation and README |
| Session store is not a public contract; files can be huge | Picker empty/slow after a Claude update; extension host stalls | Bounded reads, concurrency + caps, silent degradation, manual ID always present (US-068/070, Q-42/45) |
| My approval state is only in `participants`, returned by PR-by-id (not the list) | Yellow/green need one extra GET per reviewer and authored PR per refresh; stale if approve does not bump `updated_on` | Interval + focus + manual refresh, budget counted in `Cm`, `unknown` never shows green (US-075, spike S13) |
| Conflict detection endpoint semantics unverified; old diffstat-merge approach being removed | No or wrong yellow-conflict dot | Use `/conflicts`, `unknown` on any error, spike S14, never probe with `POST /merge` (US-083) |
| Green "merge-ready" is the user's rule, not Bitbucket's (branch rules, builds, tasks) | User merges and Bitbucket refuses | Tooltip states the basis; US-086 optional; no Merge button (US-087 Won't) |
| Personal name as a shipped default (`requiredApprovers`) and name matching ambiguity | Wrong or leaked defaults; no match | Default `[]` for published builds, match on nickname/display name/account id/uuid, not-found notice (US-082, Q-65) |
| Merge-ready toast spam or silence (first run, rule edits, approval resets, `unknown` flaps) | Annoying or missed notifications | Dedup key PR + approver set, baseline pass on first run and on rule change, `unknown` never notifies (US-091); re-arm after reset is Q-78 |
| Misconfigured rule (min below required count, empty rule, bad glob, name that never matches) | Green never or always shown | Validation with one-time warnings, guided command with warnings, tooltip shows the rule origin and what is missing (US-088..090) |
| Deprecated `minOtherApprovals` meaning differs from `minApprovals` (others vs total) | Silent change of behavior | Fallback formula value + required count, deprecation message, migration notice (US-092) |
| Dots rely on color; red/green confusion | Inaccessible | Text in tooltip and screen-reader label (Must), shape style and overridable colors (Should), US-076/077 |
| Session titles contain sensitive or hostile text | Leak in logs, markdown/command injection in UI | Never logged or persisted; plain-text rendering test (US-070) |

## 6. Out of scope for the MVP (restated)
Any write to Bitbucket; auto-fix; AI review; approve/merge/decline; git checkout/worktree management; webhooks; Server/DC; OAuth; PR creation; CI; Jira.
