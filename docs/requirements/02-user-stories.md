# 02 - User Stories

Status: draft v1 (BA) - 2026-11-30. Priority = MoSCoW. MVP = the "M" stories in epics E1-E4 (see [04-roadmap](04-roadmap.md)).
Conventions: command IDs `bitbucket-pr.*`, settings `bitbucketPr.*` (AGENTS.md). Endpoint names refer to [05-nfr-and-api-notes](05-nfr-and-api-notes.md). Items marked `ASSUMPTION:` / `OPEN:` map to [03-open-questions](03-open-questions.md).

Glossary: **new** = not yet seen by the user since it was first fetched (unread). **Relevant PR** = an OPEN PR where I am author, reviewer, or (Could) participant; in explicit mode only within configured repos, in auto/both mode across all workspaces/repos I can access (epic E7; ASSUMPTION: Q-04, Q-30..Q-39). **Thread** = a root comment plus replies. **Hot repo** = explicit repo, or repo with a tracked reviewer PR (polled every tick). **Cold repo** = accessible repo with no known relevant PR (visited by the budgeted sweep). **Sweep** = round-robin visit of cold repos.

## Epic index

| Epic | Title | Stories |
|------|-------|---------|
| E1 | Connect to Bitbucket (setup and auth) | US-001..US-004 |
| E2 | Polling engine | US-005..US-009 |
| E3 | Sidebar view | US-010..US-018 |
| E4 | Connect to the Claude Code session (the "Claude-session epic"; the request called it E5 - in this file E5 is Settings, so the new stories live here) | US-020..US-026, US-064..US-070 (session picker, added 2026-11-30) |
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

---

## E4 - Connect to the Claude Code session

Rationale: see [01-vision](01-vision.md) section 9. All launches are user-triggered.

### US-020 Manually link a PR to a session (Must)
As a developer, I want to tell the extension which Claude Code session made a PR, so that I can resume it later.
- Given a PR node, When I choose "Link Claude Code session...", Then I can (a) paste a session UUID, or (b) pick from sessions found for this workspace (US-025, if available), and also confirm the working directory (default: workspace folder).
- UPDATE 2026-11-30: the picker UX (button, QuickPick, ranking, manual fallback, linked-session display, unlink) is specified in US-064..US-070; this story keeps the storage format and UUID validation rules.
- Given a link is saved, Then it is stored in the extension's `globalState` keyed by `workspace/repo_slug#prId` with `{sessionId, cwd, linkedAt, source:"manual"}` and a linked icon appears on the PR node.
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

### US-023 Seed the unresolved comments as a prompt (Must)
- Given a PR with unresolved comments, When I open the session, Then the extension builds a prompt: header line (PR title, URL, branch), then each unresolved thread as `[file:line] author: text` plus replies, ordered by file then line, with general comments last.
- Given setting `bitbucketPr.claude.seedMode`: `terminalText` (default: text is typed into the terminal input without Enter, so I review and press Enter), `argument` (passed as the positional prompt argument of `claude`), `clipboard` (copied, terminal only resumes), `none`.
- Given the prompt exceeds a size cap (default 20,000 chars), Then it is truncated at thread boundaries with a note "N more threads omitted; see <PR URL>".
- Given I open from a single comment node, Then only that thread is seeded.
- Given comment text contains shell metacharacters or newlines, Then it is never interpolated into a shell command line unescaped (use the terminal's `sendText` of plain input or `argument` mode with proper quoting/`shellArgs`); verify in tests (see 05 security).
- Privacy: PR comment text is sent to Claude Code only because the user launched it; document this.

### US-024 Fallback when there is no linked session (Should)
- Given a PR with no link, When I choose "Open Claude (continue)", Then I can pick a directory (default: a git worktree/checkout whose branch equals the PR source branch, else workspace folder) and the terminal runs `claude --continue` there, with the same seeding rules.
- Given I choose "Start new Claude session with comments", Then `claude` is started in the chosen directory with the seeded prompt (new session; the user may link it afterwards).
- Given the PR source branch is not checked out anywhere, Then the extension does not run any git command in the MVP; it only shows a message naming the branch the user should check out first (OPEN: Q-12).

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
- Given the linked session file can no longer be found locally (deleted/pruned), Then the node shows a `warning` badge variant and the tooltip says "Linked session not found on this machine"; the link is kept, not deleted.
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
- Should: US-009, 015, 016, 017, 024, 033 and, for E7, US-056, 057, 062, 063; for the picker, the "Link and open" button of US-067
- Could: US-004 (superseded by US-049), 018, 026 and, for E7, US-058, 059, 060, 061; for the picker, clipboard prefill (US-068), "Match on PR title" ranking hint (Q-46)
- Won't (this iteration): E6; discovery of PRs only by mention; MERGED/DECLINED PRs in discovery (OPEN only); PRs in workspaces I am not a member of without an explicit repo entry; webhooks.
