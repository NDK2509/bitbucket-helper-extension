# 04 - "Link to Claude" button with a session picker

Date: 2026-11-30. Author: `senior-dev`. Request: "Add a link to claude button. Open all claude session for selecting easily".
Story: extends US-020 (manual link) with the local-session discovery of US-025 (which was "Could / OPEN Q-07"; this request
promotes it). Nothing was run inside an IDE. No commit, no `scripts/build-vsix.sh`.

## Acceptance criteria (as restated from the request)

- An inline button on every PR node, plus context menu and command palette entry, opens a QuickPick of local Claude Code sessions.
- The pick is saved as the PR's manual link (existing `LinkStore`), resumable with the existing `claude --resume <id>` path.
- "Enter session ID manually..." fallback; "Link" and "Link and open" choices.
- vscode-free session index: id, cwd, branch, title, mtime; fast, bounded, tolerant; newest N (setting `bitbucketPr.claude.sessionListLimit`, default 200).
- Ranking: branch match, then workspace, then recency; label = title, description = branch + age, detail = cwd with `~`; filtering on description and detail; "only this workspace" toggle.
- Privacy: local only, no logging of session text, UUID validation before storing/using.
- Linked session shown on the PR node; Unlink available. Manifest test, unit tests with fixtures, README.

## The actual session file format (observed on this machine, Claude Code 2.1.318)

Inspected 97 transcripts under `~/.claude/projects/` (7 project folders; `CLAUDE_CONFIG_DIR` is not set here). I printed only keys, line
types, counts and byte offsets, never message text (my scripts are in the scratchpad, not in the repo).

- Layout: `<config dir>/projects/<encoded cwd>/<session-id>.jsonl`. The folder name is the cwd with every non-alphanumeric character
  replaced by `-` (true for 97/97), but I read the real cwd from the lines instead of decoding the name (decoding is ambiguous).
  Project folders also contain a `<session-id>/` directory and `memory/`; only top-level `<uuid>.jsonl` files are sessions. 97/97 file
  names are UUIDs and 97/97 equal the `sessionId` recorded inside.
- One JSON object per line, each with a `type`. Types seen: `session-owner`, `queue-operation`, `user`, `assistant`, `attachment`,
  `system` (subtypes `turn_duration`, `compact_boundary`, ...), `file-history-snapshot`, `api-request`, `api-request-blob`,
  `api-request-shape`, `ai-title`, `custom-title`, `last-prompt`, `mode`, `permission-mode`, `cost-state`, `tools-used`, and a few latches.
- `user`, `assistant`, `attachment`, `system` lines carry `cwd`, `gitBranch`, `sessionId`, `timestamp`, `version`, `isSidechain`; `user` also has
  `isMeta`, `isCompactSummary`. `session-owner` (first line) has only `sessionId` and account ids, no cwd.
- Title sources: `{"type":"ai-title","aiTitle":...}` (88 of 97 files; re-emitted many times with the same value, 1 distinct value per file),
  `{"type":"custom-title","customTitle":...}` (user rename; 13 lines in total), `{"type":"last-prompt","lastPrompt":...}` (97/97).
  No `summary` line type exists in these files.
- Where things are: first real user prompt and first `cwd` end within 57 KB of the start (p90: 5.5 KB). The **first** `ai-title` can be
  up to ~1 MB in (huge `api-request-blob` lines of ~125 KB each sit before it), so reading the head alone misses it; but the **last**
  `ai-title` was within 34 KB of the end in all 88 files, and `last-prompt` within 28 KB. Hence: head window plus tail window.
- First user prompt shapes: `message.content` is a string (43), or an array of `{type:'text'}` parts (some with `image` parts);
  13 start with an injected `<ide_opened_file>` part and 1 with `<ide_selection>`; 31 are slash commands rendered as
  `<command-message>..</command-message><command-name>/x</command-name>[<command-args>..</command-args>]`.
- `gitBranch` changes during a session: for 30 of 97 sessions the first and last branch differ (a session typically starts on a base
  branch and creates the PR branch later). `HEAD` appears for detached checkouts.
- Message count is not stored anywhere cheap (no counter line), so it is not provided (see limitations).

## Files changed

New
- `src/session/sessionIndex.ts` - vscode-free discovery and parsing: `listSessions`, `resolveClaudeConfigDir`, `SessionSummary`.
- `src/session/sessionRanking.ts` - `rankSessions`, `formatRelativeTime`, `shortenPath`.
- `src/session/sessionPickerModel.ts` - pure model of the quick-pick rows (groups, label/description/detail, `$(icon)` escaping).
- `src/commands/sessionPicker.ts` - the QuickPick UI (`createQuickPick`, async load with busy state, folder toggle button, manual item).
- `test/unit/session/sessionIndex.test.ts` (18 tests, temp-dir fixtures), `sessionRanking.test.ts` (ranking, time, `~`, picker model),
  `link.test.ts` (LinkStore, UUID guard, manual-wins).

Modified
- `src/commands/session.ts` - `linkSession` rewritten (picker, manual fallback, confirmation, link, optional open); `askWorkingDirectory` extracted;
  `linkSession`/`openClaudeSession` now take the `Logger`; `openClaudeSession` unchanged otherwise.
- `src/commands/index.ts` - passes `terminals` and `log`.
- `src/session/link.ts` - `SessionLink.title?`; `LinkStore.set` rejects non-UUID ids.
- `src/session/marker.ts`, `src/session/cwd.ts` - export `isPlausibleAbsolutePath`, `isInside` (reused, not duplicated).
- `src/views/treeModel.ts` - optional `linkTitle`; description `Claude: <title (30 chars)>` and tooltip `Claude session: <title>`.
- `src/controller.ts` - passes `linkTitle`. `src/config/settings.ts` - `claude.sessionListLimit` (clamped 10..2000, default 200).
- `package.json` - command title "Link to Claude Session...", inline `view/item/context` entry (`inline@0`, PR nodes only), new setting.
- `test/unit/views/treeModel.test.ts`, `test/unit/manifest.test.ts`, `README.md`.

## Decisions and why

- **Reused `bitbucket-pr.linkSession` instead of adding `bitbucket-pr.linkClaudeSession`.** The request said "e.g."; a second command that does
  the same thing would be dead duplication and the old id already exists in menus/state. It was only retitled. Easy to rename if you insist.
- **Tail window is required** (measured, see above), so each file is read as 128 KB head + 128 KB tail (one read if <= 256 KB). Partial first/last
  lines of a window are dropped, so a window never parses a cut-off line or a split UTF-8 character. A 2.5 GB sparse file is covered by a test.
- **Branch matching uses both the start and the last branch** of the transcript (30/97 sessions differ), the last one being shown.
- **Title order:** custom title, latest AI title, first human prompt (skips `isMeta`, sidechain, tool results, `<ide_*>`, `<system-reminder>`,
  rendering slash commands as `/name args`), then `last-prompt`, then "(untitled session)". All pass through the existing `oneLine` sanitizer
  (control/bidi characters removed, 80 chars). Titles are additionally escaped in the picker so `$(icon)` text is not rendered.
- **Confirmation is a modal dialog** ("Link" / "Link and open" / Cancel) showing the title and folder, because linking the wrong session is the likely
  mistake and "Link and open" starts a terminal. Dismissing does nothing.
- **UUID validated three times:** file names must match the UUID pattern to be listed, the manual input has `validateInput`, and `LinkStore.set`
  throws for anything else (an id beginning with `-` would otherwise become a CLI flag). No shell is involved (existing `shellPath`/`shellArgs` launch).
- **"Only this workspace" keeps branch matches** from other folders (a worktree of the same PR branch is still relevant); documented in the tooltip/README.
- The link stores the session **title** (<= 80 chars, from the user's own transcript) in `globalState` so the tree can show it without re-reading files.
  Description-marker links have no title and keep the text "session linked".
- Duplicated session ids in different project folders are collapsed (newest wins).

## Verification (real runs, 2026-11-30)

- Baseline before changes: typecheck, lint, 243 tests, format:check all green.
- After: `npm run typecheck` clean; `npm run lint` clean; `npm run format:check` "All matched files use Prettier code style!";
  `npm run compile` OK (dist/extension.js 130.1 kb); `npm test`: 24 files, 278 tests passed (35 new).
- Real-data smoke test (bundled `listSessions` against this machine's `~/.claude`, only counts printed): 97 transcripts found and parsed in 132 ms,
  97 with cwd, 91 with branch, 30 with a differing start branch, 0 untitled, longest title 83 chars (80 + "..."), 0 multi-line titles; ranking with a
  real branch name produced 4 branch matches. This confirms the parser against real files; it is not part of the test suite (it would depend on the machine).

## Not verified / limitations

- **Nothing was exercised inside VS Code / Antigravity**: the QuickPick (busy state, separators, `alwaysShow` manual row, the folder toggle button and its
  tooltip swap), the modal, the inline icon and the "Link and open" terminal launch are type-checked and the logic around them is unit-tested, but the UI itself was not seen.
- The transcript format is an observed implementation detail of Claude Code 2.1.318; other versions may differ (degrades to untitled/empty list, manual entry still works).
- Message count was skipped: it is not cheap (no counter in the file; it would need a full scan).
- Sessions with no recorded cwd (none here) ask for a folder after picking.
- Windows paths (`C:\...`) are accepted by the path check and compared with `path.relative`, but this was only reasoned about, not run on Windows.
- Large single lines (>128 KB, e.g. `api-request-blob`) that straddle a window edge are skipped, which is intended; a pathological transcript whose title lines are all
  in an unread middle would show the first prompt instead.
- The saved title can become stale if the session is renamed later; re-link to refresh it.

## Next steps / for `ba`

- US-020/US-025 acceptance text should be updated: US-025 is now implemented across all projects (not just the chosen directory) with branch/workspace ranking; Q-07 can be closed with the measured format above.
- Idea (not done): an inline Unlink button, and "refresh title from disk" when opening a session.
