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
| 2026-11-30 | New requirement: "Add a link to claude button. Open all claude session for selecting easily" -> session picker stories US-064..US-070 in E4, phase P1.3; US-025 promoted from Could to Must and superseded by US-065. Local-only link, ranking branch > workspace > recency, manual ID fallback, bounded reads, content never logged. | User (verbatim) / BA |
