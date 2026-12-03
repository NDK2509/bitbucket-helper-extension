# 11 - Start a NEW Claude session when a PR has no linked session

Date: 2026-12-03. Author: `senior-dev`. Request (verbatim): "Allow me to create a new claude session if there is no
available linked session". Nothing was run inside an IDE. No commit, no `scripts/build-vsix.sh`.

## Acceptance criteria (as restated)

1. Entry points: command `bitbucket-pr.startNewSession` (palette, PR context menu, inline on PRs without a link); first
   row "$(add) Start a new Claude session for this PR" in the Link picker; "Link existing session... / Start new session"
   choice in Open Claude Code Session and Send Attached Comments to Claude when nothing is linked.
2. The new session opens per `bitbucketPr.claude.openIn`; the seeded text (never submitted) is a PR context block plus the
   attached comments, else the unresolved comments, else only the context with a hint to type a request.
3. Right working folder (git remote match, QuickPick for several/none); branch warning; confirmed fetch + checkout only when
   simple and safe.
4. Auto-link: `--session-id <uuid>` + immediate link for the terminal; best-effort discovery for the extension tab.
5. Safety: user-triggered, no auto-submit, no comment text on a command line, UUID validated, confirm before replacing a link.
6. Tests for the pure logic, manifest test, README, design notes; typecheck/lint/compile/format:check/test green.

## What was built

- **Command and menus.** `bitbucket-pr.startNewSession` ("Start New Claude Session"): palette (signed in), PR context menu
  (`session@0`), inline button `inline@1` with `viewItem =~ /^pr(Attached)?$/` (so only PRs without a link; context values
  `prLinked*` are excluded).
- **Link picker.** New first row, `PickerResult` gained `{kind:'new'}`, `pickAndLinkSession` gained `offerNew` and the
  outcome `startNew`. "Link to Claude Session..." starts a new session on that outcome.
- **No-link choices.** Open Claude Code Session: "Link existing session...", "Start new session", and
  "Continue latest session in the workspace folder" (see Decisions). Send Attached: "Link existing session..." or "Start new
  session" (attached comments become the first prompt and are detached afterwards under the existing
  `clearAttachmentsAfterSend` rule). Dismissing the notice cancels.
- **Orchestration** `src/commands/newSession.ts` (`runNewSession`): replace-link confirmation -> folder -> branch check ->
  prompt -> launch (extension, else terminal) -> link. A thread node passes its picked comments as the hand-over.
- **Pure, vscode-free modules (unit tested)**
  - `src/session/newSession.ts`: `generateSessionId` (injectable, validated UUID), `newSessionTitle`, `newSessionLink`.
  - `src/session/newSessionPrompt.ts`: `formatContextBlock`, `buildNewSessionPrompt` (uses the existing `buildPrompt`, so
    the same sanitizer/numbering; the size cap covers context + comments), `threadsForNewSession`.
  - `src/session/newSessionTarget.ts`: `newSessionTerminalReason` (decision matrix), `startNewSessionInExtension`,
    `newSessionSeedMode`, `newSessionFallbackNotice`.
  - `src/session/newSessionFolder.ts`: `selectFolder`. `src/git/remoteParser.ts`: `parseRemoteConfig`, `remoteFor`.
  - `src/git/branchSwitch.ts`: name allow-lists, `assessBranch`, `planBranchSwitch` (argument lists only).
  - `src/session/newSessionDiscovery.ts`: `judgeCandidates`, `watchForNewSessions` (injected clock/scan).
  - `src/session/launchPlan.ts`: `newSessionId` -> `['--session-id', id]`; `src/session/cwd.ts`: `sameDirectory`.
  - `src/session/sessionIndex.ts`: `snapshotSessionIds`, `listSessionsSince`.
- **VS Code / process glue.** `src/git/gitCli.ts` (git as `execFile`, `GIT_TERMINAL_PROMPT=0`; also now used by
  `suggestRepos.ts`), `src/commands/newSessionWatchers.ts` (status-bar message, notices, one watch per PR, disposed with the
  extension), `src/commands/sessionSupport.ts` (`workspaceFolderPaths`, `sessionsAllowed`, `promptPr` moved out of
  `session.ts` to avoid an import cycle), `ClaudeExtensionPort.open` now accepts `sessionId | undefined`.
- **Setting.** `bitbucketPr.claude.newSessionAutoLink` (boolean, default true). `openIn` description now mentions new sessions.
- **Docs.** README (new section, feature list, settings table, privacy, known limitations), design section in
  `docs/design/claude-extension-integration.md`.

## Decisions and why

- **`claude --session-id` verified** with `claude --help` on 2.1.335: "`--session-id <uuid>` Use a specific session ID for the
  conversation (must be a valid UUID)". I did not run `claude` (would call the API).
- **Extension path is a new `createPanel(undefined, prompt)`.** Read in Claude Code 2.1.334's `extension.js`:
  `primaryEditor.open(A,R)` -> `createPanel(A,R,...)`, whose resume logic is inside `if(e){...}`; with no id it creates a new panel.
  Not run.
- **Extension folder.** The extension has no folder argument; the best evidence is that it works from the first workspace
  folder. So `auto` uses the extension only when the PR folder is the first workspace folder, else a terminal in the right
  folder (with a notice); `extension` mode goes ahead and warns on a mismatch. This is the least certain assumption.
- **Seed mode.** `argument` becomes `terminalText` for new sessions (`claude "<text>"` submits it, which breaks "never
  auto-submitted"), `none` becomes `clipboard` (otherwise the new session would have no PR context). The user's setting is
  unchanged for the existing commands.
- **Kept "Continue latest session"** as a third button in Open Claude Code Session. Your list named only Link/Start/Cancel;
  I did not remove an existing capability without being asked. Deleting it is a one-line change (`CONTINUE_LATEST`).
- **Watcher instead of one-shot discovery.** Claude Code writes the transcript when the first message is sent and we never send
  it, so right after launch there is nothing to find. A baseline of transcript ids is taken before opening; then 5 s polls for
  10 minutes (file names only; new files parsed through the existing defensive summarizer), a 5 s settle after the first hit.
  Candidates need a recorded cwd equal to the PR folder / the extension folder (plus real-path aliases). Silent link only for
  exactly one candidate whose branch (start and end) equals the PR source branch and with `newSessionAutoLink` on; otherwise
  "Link this session" (one) or a list (several). Nothing found -> a notice pointing at "Link to Claude Session...".
  If the PR got another link meanwhile, a modal confirms before replacing.
- **Branch switch is deliberately conservative**: tracked files must be clean (untracked files are ignored because git itself
  refuses to overwrite them; a test proves the file survives), a remote of that folder must point at the PR repository,
  branch/remote names pass an allow-list (no leading `-`, no `..`, no `@{`, ...), commands are only `fetch` and `checkout`,
  existing local branches are checked out as they are (not updated), modal shows the exact commands. A failing fetch (e.g. fork PR)
  changes nothing.
- **Terminal reuse.** `ClaudeTerminals` keys terminals by PR; if one is open, nothing new is started (message says so) and no link
  is saved.
- **Link before first message (terminal).** Saved immediately as requested; documented that a session closed before any message
  never exists in Claude Code.

## Verification (real command output)

| Command                | Result                                                       |
| ---------------------- | ------------------------------------------------------------ |
| `npm run typecheck`    | clean                                                        |
| `npm run lint`         | clean                                                        |
| `npm run compile`      | typecheck clean, esbuild `dist/extension.js` 234.5kb, done   |
| `npm run format:check` | "All matched files use Prettier code style!"                 |
| `npm test`             | 41 files, 630 tests passed                                   |

New automated coverage: session id generation/validation and link saving through `LinkStore` (incl. replace); decision matrix for
`newSessionTerminalReason` (mode x extension availability x folder) and `startNewSessionInExtension` with a fake port (open
without id, tab confirmation, clipboard fallback, open failure, terminal mode never probes); prompt with/without comments,
attached vs unresolved scope, size cap on the whole text, too-large first comment, sanitizing of PR title/branches; folder
selection (single / several / none / `origin` preference / case-insensitive); branch allow-lists and switch plan (no force/reset
flags, option-like names rejected); candidate judgement and the polling loop with a fake clock (settle rescan, abort, failing scan,
window end); `listSessionsSince`/`snapshotSessionIds` on temp transcript trees (new vs known vs old vs corrupt);
`buildLaunchPlan` with `--session-id` (UUID enforced, no bypass flags, text never in argv unless `argument`); remote config parsing;
**real git against throw-away repos** (current branch, detached HEAD, dirty tracked file, fetch + tracking checkout, existing
local branch, failing fetch leaves the tree alone, untracked file in the way is refused with data intact); manifest checks
(command, palette, context menu, inline `pr(Attached)?` regex, setting, picker row, README).

## Proven vs unverified

Proven (tests): all pure decisions above; the git fetch/checkout sequence against real repositories; link persistence; manifest
wiring; typecheck/lint/bundle.

Not proven (needs the IDE; I cannot run it):
- That `primaryEditor.open(undefined, prompt)` really opens a new tab with the text in its input, and which folder it starts in.
- That the QuickPick/modal flows, inline button placement (`inline@1`) and the status-bar message look and behave right.
- That a real `claude --session-id <uuid>` terminal session appears as `~/.claude/projects/<folder>/<uuid>.jsonl` and
  `--resume <uuid>` finds it after a first message.
- That the transcript of an extension-created session records `cwd` and `gitBranch` as the watcher expects (observed layout on 2.1.318).
- Behaviour with several workspace folders, symlinked folders, forks, remote/WSL workspaces (non-`file:` folders are ignored).

## Known issues / risks

- Terminal-created session is linked before Claude stores it; closing the terminal without a message leaves a dead link
  (Unlink fixes it). Cheap improvement later: drop the link when the terminal exits early or no transcript appears.
- The watcher is in memory: reloading the window during the 10 minute window drops it (user links by hand).
- Extension start folder assumption (first workspace folder), see Decisions.
- `docs/requirements/02..04` show as modified in `git status`; I did not touch them (another agent or you).

## What you should test

1. PR without a link: click the inline sparkle button. Expect the folder to be picked silently when one open folder has the PR's
   Bitbucket remote; with a different branch checked out expect the modal with the exact git commands.
2. Same with `bitbucketPr.claude.openIn` = `terminal`: a terminal `Claude: PR #N` starts `claude --session-id ...`, the context
   is typed but not sent, the PR now shows `Claude: New session for PR #N`; send a message, close it, click Open Claude Code Session
   and check it resumes.
3. With `auto` and the Claude Code extension: new tab with the text in its input; send a message; within ~5-10 s expect either the
   "Linked the new Claude session ..." notice (one session, right folder and branch) or the "Link this session" prompt.
4. Palette / link picker first row / "Start new session" from Open and from Send Attached (attached comments should become the
   prompt and be detached).
5. A PR that already has a link: expect the replace/keep modal.
6. Dirty tracked file + different branch: expect only a warning with "Start anyway". Fork PR: fetch error, nothing changed.

## Requirement gaps for `ba`

- Should "Continue latest session" stay as a choice when no session is linked? (kept for now)
- Should a dead terminal link (no first message) be removed automatically?
- Multi-root workspaces: which folder should the Claude Code extension tab start in if the PR folder is not the first one?
