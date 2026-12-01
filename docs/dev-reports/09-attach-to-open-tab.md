# 09 - Attach comments to a session that is already open in a Claude Code tab

Date: 2026-12-01. Author: `senior-dev`. Follow-up to reports 05 and 08. Design notes and the full research table are in
`docs/design/claude-extension-integration.md` (section "Sessions that are already open"). Nothing was run inside an IDE.
No commit, no `scripts/build-vsix.sh`.

## Bug (user report)

Notice shown: "Opened the session in a Claude Code tab with 1 attached comment(s) in its input ... (If that session was
already open in a tab, Claude Code does not apply the text.)" and the user's words: the tab opened but the text was not in
the input. Root cause confirmed in code (Claude Code 2.1.333, same in 2.1.332): `primaryEditor.open(sessionId, prompt)`
for an open session only calls `reveal()`, shows its own "prompt not applied" notice and returns `undefined`; the prompt is
dropped, the command gives no signal, and this extension nevertheless claimed success and cleared the attachments.

## Findings

Proven from code (details and the full command table in the design doc):

- Installed now: `anthropic.claude-code` 2.1.333 and 2.1.332; the relevant code is identical.
- `createPanel` with an open session (tab, sidebar chat or restored tab): reveal, notice only when a prompt was passed,
  nothing applied. **Without a prompt it is a silent pure "reveal this session".** The command's return value is
  `undefined` in every case.
- **No command sets or appends free text in an existing session's input.** Free text only enters through the initial
  prompt of a new panel, or the webview's internal comms.
- File mentions can be inserted: `claude-vscode.addToChat(uri)` builds `@path` from a `file://` URI (relative inside a
  workspace folder, absolute otherwise, quoted with spaces, refused with `#` or `"`) and delivers it to **all visible chat
  surfaces** (not addressable per session; if none is visible, the last created chat is revealed, which may be another
  session). `insertAtMention`, `focus` and `claude-code.insertAtMentioned` only mention the active text editor / focus.
  `sidebar.open({prompt})` cannot address a session. The URI handler ends the same way as the command.
- Open-tab detection: Claude Code's own test is `TabInputWebview` with `viewType.includes("claudeVSCodePanel")`; the tab
  label is the session title cut to 24 characters plus an ellipsis (or `Claude Code` without a title). It matches labels to
  titles itself, which I mirrored. A sidebar-held session has no tab.
- VS Code core (Antigravity 1.107.0 workbench): `editor.action.clipboardPasteAction` calls `activeWebview.paste()` when the
  webview is focused; webview panel view types are prefixed `mainThreadWebview-` (hence `includes`).

Unverified (cannot run the IDE here): that a mention reaches the input of the right session; that 350 ms after `reveal()`
is enough for the host to see the panel as visible; that Claude then reads an out-of-workspace file without a permission
prompt (CLI side not inspected); that paste reaches Claude's input after `claude-vscode.focus`; that the tab count stays
flat for a sidebar-held or restored session; the label of a session whose title is still loading.

## What changed

Behaviour:

- Before opening, Claude Code tabs are listed. A tab label matching the linked session title means "open": the session is
  revealed with **no prompt** (no Claude Code notice). Otherwise the prompt is offered and the tab count decides: a new tab
  means the prompt was applied; no new tab means the session was open and the prompt was dropped.
- Open session (either way): the full prompt is **always copied to the clipboard**, then (after confirming a Claude tab is
  the active editor, plus a settle delay) per new setting `bitbucketPr.claude.alreadyOpenDelivery`:
  `mention` (default) writes the prompt to `<globalStorage>/attached-comments/<ws>-<repo>-pr<id>-<timestamp>.md` (file
  0600, dir 0700, files older than 7 days pruned on the next write, outside the repo and workspace) and calls
  `claude-vscode.addToChat`; `paste` focuses the input and calls `editor.action.clipboardPasteAction` (opt-in, only with a
  Claude tab active); `clipboard` only focuses and copies. Mention and paste are skipped, and the notice says so, when the
  tab was not confirmed in front, the command is missing, the path contains `#` or `"`, or writing/copying failed.
- Never auto-submits; no comment text on any command line; same sanitized, size-capped prompt.
- Truthful notices. New tab: "Opened the session in a new Claude Code tab with N ... in its input". Open session: e.g.
  "Session already open (Claude Code does not apply a prompt to it): focused it, asked Claude Code to add an @-mention of
  <file>.md, copied the full prompt to the clipboard. Prompt copied — paste (Ctrl+V) into the Claude input if it is not
  shown. Nothing was sent; review it and press Enter. The file is outside the workspace, so Claude Code may ask permission
  ...". It never says the text is in the input for an open session.
- Attachments: `launchClaudeSession` now returns `delivered | unconfirmed | failed`. They are cleared after send only on
  `delivered` (setting on). On `unconfirmed` (open tab, or an open terminal where the text was only copied) they are kept
  and the notice says so and offers **Clear attached comments now**. Setting description updated.
- New command **Copy Attached Comments Prompt** (`bitbucket-pr.copyAttachedPrompt`): palette and PR context menu
  (`attachments@4`, clear moved to `@5`). Builds the same prompt (attached threads, or offers unresolved), copies it, sends
  nothing, needs no linked session.
- The "Open Claude Code Session" command (no attachments) gets the same open-session handling.

Files:

- New: `src/session/existingTab.ts` (vscode-free: label matching, open-state classification, mentionable-path check, file
  stem, `deliverToExistingTab`, `existingTabNotice`), `src/claudeExtension/promptFiles.ts` (node-only file writer and
  pruning), `test/unit/session/existingTab.test.ts`, `test/unit/claudeExtension/promptFiles.test.ts`.
- Changed: `src/session/openTarget.ts` (port extended with tab listing, waits, file write, mention, paste; request and
  result types; decision flow), `src/claudeExtension/vscodePort.ts` (tab inspection, waits, mention and paste adapters),
  `src/commands/session.ts` (outcome type, notices, clear-now button), `src/commands/attachments.ts` (shared thread
  choice, copy command, clear only on `delivered`), `src/commands/index.ts`, `src/extension.ts` (storage directory),
  `src/config/parse.ts`, `src/config/settings.ts`, `package.json` (command, menus, setting, descriptions), `README.md`,
  `docs/design/claude-extension-integration.md`, tests `openTarget`, `parse`, `manifest`.

## Decisions and why

- Pre-detection by label plus post-verification by tab count, because neither alone is reliable: labels can be stale and
  the sidebar has no tab, while the tab count cannot avoid Claude Code's own "prompt not applied" notice.
- `mention` is the default as briefed; the file lives in extension global storage (private, outside the repo) rather than
  the OS temp dir (world-listable) or the repo. The cost: Claude may ask permission to read it. Said in the notice and docs.
- `paste` is opt-in: `clipboardPasteAction` acts on whatever is focused, so a wrong focus could paste comment text into
  another input. It is guarded (a Claude tab must be the active editor, the focus command is skipped when an editor
  selection exists because it would mention that selection) but still unverified.
- Mentions are skipped when no Claude tab is confirmed active, because Claude Code would hand them to whichever chat it
  considers visible.
- Open-session delivery is never "confirmed", so attachments are kept by design; the "Clear now" button avoids a dead end.

## Commands run (real results, in /home/kynguyen/Projects/bitbucket-ext)

| Command                | Result                                                       |
| ---------------------- | ------------------------------------------------------------ |
| `npm run typecheck`    | passed                                                       |
| `npm run lint`         | passed, no findings                                          |
| `npm run compile`      | passed (`dist/extension.js` 202.3 kb)                        |
| `npm run format:check` | "All matched files use Prettier code style!"                 |
| `npm test`             | 34 files, 496 tests passed (was 466 before this change)      |

Unit coverage: decision matrix (not open / matching label / truncated label / other tabs only / no tabs and no new tab /
unknown title) x delivery (`mention`, `paste`, `clipboard`) x failures (mention command missing, file write fails,
mention rejects, unmentionable path, tab not confirmed, paste fails, clipboard fails) x modes (`auto`, `extension`), the
no-prompt and clipboard-seed cases unchanged, label matching, path rules, file stem sanitization, notice wording (never
claims input delivery), file writer (content, 0600/0700, pruning, failure), setting parser, manifest (command, palette,
menu slots unique, setting, README). `src/commands/*.ts` and `vscodePort.ts` have no unit tests (they need the VS Code API).

## Known issues and risks

- All Claude Code behaviour is from reading code; see "Unverified" above. The clipboard copy is the only path that does not
  depend on it.
- A mention is delivered to every visible Claude chat, so a second visible session also gets the file mention.
- A label match can be a false positive (two sessions with the same title): then the session is opened without a prompt and
  the fallback is used, and the notice would say "already open" although a new tab was created. Harmless but inaccurate.
- If a new tab takes longer than 3 s to appear, the fallback runs on a tab that already has the prompt (duplicate mention).
- The stored link title can be stale; link made from a description marker has none (then detection falls back to the tab
  count).

## Requirement gaps for `ba`

- Should attachments be cleared automatically when the user confirms in the notice that the text arrived? Today the only
  confirmation path is the "Clear now" button.

## What the user should test (in Antigravity IDE or VS Code, with Claude Code installed)

1. Link a session to a PR, open that session in a Claude Code tab, attach one comment, run **Send Attached Comments to
   Claude** from the PR. Expected: the session tab comes to the front, an `@.../attached-comments/...md` mention appears in
   its input (or does not: then report it), the clipboard holds the full prompt, the notice lists exactly those steps,
   nothing is sent, and the attachment is still there with a "Clear attached comments now" button.
2. Press Ctrl+V in the Claude input: the full text should appear. Check that Claude can read the mentioned file (it may ask
   permission once).
3. Set `bitbucketPr.claude.alreadyOpenDelivery` to `paste` and repeat: the text should appear in the input without Ctrl+V.
   If it pastes somewhere else or nowhere, report it and keep `mention`.
4. Close the session tab and send again: a new tab opens with the text in its input, the notice says "in its input", and
   the attachment is cleared.
5. Hold the session in the Claude Code side bar instead of a tab and send: it should take the open-session path.
6. Have two Claude tabs visible side by side and check which one receives the mention.
7. Run **Copy Attached Comments Prompt** from the PR context menu and the palette and paste it by hand.
8. Check `~/.config/<your IDE>/User/globalStorage/local-dev.bitbucket-pr-assistant/attached-comments/` contains the file
   with permissions `-rw-------`.
