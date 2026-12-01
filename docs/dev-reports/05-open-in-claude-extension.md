# 05 - Open the linked session in the Claude Code extension

Date: 2026-12-01. Author: `senior-dev`. Request (verbatim): "Update the open terminal session by open new session tab on
claude extension exists". Extends the "Open Claude Code Session" / "Link and open" flow from report 04.
Nothing was run inside an IDE. No commit, no `scripts/build-vsix.sh`.

## Acceptance criteria (as restated)

- When `anthropic.claude-code` is installed and usable, "Open Claude Code Session" and "Link and open" resume the linked
  session as a new tab in that extension instead of a terminal; otherwise (missing, inactive, command absent, call fails)
  the existing terminal path runs.
- New machine-scoped setting `bitbucketPr.claude.openIn`: `auto` (default) | `extension` | `terminal`.
- The unresolved-comments prompt is seeded without submitting; session id validated as UUID; no shell command line, no
  bypass flags; same sanitized prompt builder.
- Handle a linked cwd that is not the open workspace.
- Small vscode-free decision module, unit-tested; manifest test and README updated.

## Findings (details and caveats in `docs/design/claude-extension-integration.md`)

- Installed extension: `anthropic.claude-code` 2.1.332 (Antigravity IDE; no `~/.vscode/extensions`). Activation
  `onStartupFinished`. Untrusted workspaces unsupported.
- `claude-vscode.primaryEditor.open(sessionId?, initialPrompt?)` is the command the documented
  `vscode://anthropic.claude-code/open?session=&prompt=` URI handler calls. It opens an editor tab via
  `createPanel(sessionId, prompt, ...)`. `claude-vscode.editor.open` takes extra internal args and rewrites the user's
  `claudeCode.preferredLocation`; `claude-vscode.sidebar.open` takes only `{prompt}` (no session). So I use
  `primaryEditor.open`.
- The prompt goes to the webview's `initialPrompt` and is applied with `setInputText`; no send on that path (read in
  code, matches the docs: "pre-filled but not submitted automatically"). If the session is already open the extension
  reveals it and says the prompt was not applied.
- Resume is relative to the folder open in the window (plus worktrees of its repo from Claude Code 2.1.300). An unknown
  session starts a fresh conversation with the prompt prefilled. No cwd argument exists.

## What changed

- `src/session/openTarget.ts` (new, vscode-free): types, `openInClaudeExtension(request, port)`, `terminalReason`,
  `extensionSeed`, `isOutsideWorkspace`, `fallbackNotice`, constants for the extension id and command.
- `src/claudeExtension/vscodePort.ts` (new): adapter using `extensions.getExtension`, `activate()`,
  `commands.getCommands(true)`, `claudeCode.useTerminal`, `executeCommand`, `env.clipboard`.
- `src/commands/session.ts`: `SessionLaunchers { terminals, extension }` replaces the `terminals` parameter; the prompt is
  built before the directory check; extension first, terminal path unchanged afterwards; notices.
- `src/commands/index.ts`, `src/extension.ts`: wiring.
- `src/config/parse.ts` (`parseOpenInMode`), `src/config/settings.ts` (`claude.openIn`), `package.json` (setting, machine
  scope, seedMode descriptions mention the extension tab).
- Tests: `test/unit/session/openTarget.test.ts` (new), `test/unit/config/parse.test.ts`, `test/unit/manifest.test.ts`.
- `README.md` (feature line, "Where the session opens", settings table, privacy and limitations),
  `docs/design/claude-extension-integration.md`.

## Decisions and why

- Command over URI: fork-specific URI schemes, and a URI would carry comment text in a URL.
- Seeding: the extension accepts a prompt argument and does not submit it, so it is used. `seedMode` is respected:
  `terminalText`/`argument` -> input box, `clipboard` -> open and copy (after a successful open), `none` -> open only.
  The extension has no "already open" signal, so the prompt can be dropped in that case (the extension tells the user).
  I did not copy to the clipboard as a silent extra.
- `auto` goes to a terminal when the linked folder is outside every workspace folder (the extension would start a fresh
  conversation) and when `claudeCode.useTerminal` is true (the user picked terminal mode). `extension` overrides both and
  warns about the folder case. Both reuse the existing `isInside` helper and the link's `cwd`.
- "Continue latest session" (no link) always uses a terminal: the extension has no equivalent.
- Failure of the open command falls back to a terminal with a warning; the error text goes to the log only.

## Commands run (real results)

- `npm run typecheck`: pass. `npm run lint`: pass. `npm run compile`: pass (`dist/extension.js` 137.1 kb).
- `npm run format:check`: pass. `npm test`: 25 files, 294 tests, all pass.

## Unverified / known issues

- Not run in Antigravity or VS Code: the real command call, the tab appearing, the prefilled text, the "already open"
  message and the fresh-conversation case are from reading `extension.js` 2.1.332 and the docs only.
- `claude-vscode.primaryEditor.open` is not a documented API (only the URI is); other versions are unchecked. Failure
  falls back to a terminal, but a silent behaviour change (e.g. different args) would not be detected.
- Worktrees outside the workspace path resume fine in the extension (2.1.300+) but `auto` still uses a terminal for them
  because the path check cannot tell a worktree from an unrelated folder; `extension` mode handles it.
- If the session is already open in a tab, the prefilled text is not applied.
- Remote windows (extension host split) were not considered.

## Requirement gaps for `ba`

- Whether "Open Claude Code Session" should also offer a "choose where" prompt, and whether the prompt should be copied
  to the clipboard when the session is already open.

## Next steps

Manual check in the IDE: set `openIn` to `extension`, link a session in the workspace, run the command, confirm a tab with
the text unsent; repeat with the session already open, with a folder outside the workspace, and with the extension
disabled.
