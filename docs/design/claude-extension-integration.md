# Opening a linked session in the Claude Code extension

Date: 2026-12-01. Author: `senior-dev`. Nothing here was run inside an IDE; every extension finding below comes from
reading the installed package and its bundled code, plus the public docs.

## What was inspected

- Installed: `~/.antigravity-ide/extensions/anthropic.claude-code-2.1.332-linux-x64` (Antigravity IDE). Identity in
  `.vsixmanifest`: publisher `Anthropic`, id `claude-code`, so the extension id is `anthropic.claude-code`
  (`getExtension` is case-insensitive). `~/.vscode/extensions` does not exist on this machine.
- `package.json`: `engines.vscode ^1.94.0`, `main ./extension.js`, `activationEvents ["onStartupFinished",
"onWebviewPanel:claudeVSCodePanel"]`, `capabilities.untrustedWorkspaces.supported = false`.
- Public docs: https://code.claude.com/docs/en/vs-code (URI handler, commands, `claudeCode.*` settings).

## Findings

### Commands (contributes.commands, all registered by the extension)

`claude-vscode.editor.open` ("Open in New Tab"), `.editor.openLast`, `.primaryEditor.open` ("Open in Primary Editor"),
`.window.open`, `.sidebar.open`, `.newConversation`, `.reopenClosedSession`, `.terminal.open`, `.focus`, and others.

Handler argument shapes, from `extension.js` (minified names omitted):

| Command                             | Arguments                                                                                                                                                                                                                                                                                                        |
| ----------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `claude-vscode.primaryEditor.open`  | `(sessionId?: string, initialPrompt?: string)` -> `createPanel(sessionId, initialPrompt, <view column>, undefined, fullEditor=true)`. This is exactly what the URI handler calls for `/open`.                                                                                                                      |
| `claude-vscode.editor.open`         | `(sessionId, initialPrompt, viewColumn, newSessionGroupId, fullEditor, { programmatic })`. Without `programmatic` it also rewrites the user's `claudeCode.preferredLocation` to `panel`; the sixth argument is internal. Not used.                                                                                |
| `claude-vscode.sidebar.open`        | `({ prompt })` only; takes no session id. Not usable for resume.                                                                                                                                                                                                                                                 |
| `vscode://anthropic.claude-code/open` | Query `session` (UUID, validated by the extension; invalid is ignored) and `prompt` (URL-encoded). Handler: `executeCommand`-equivalent call of `claude-vscode.primaryEditor.open(session, prompt)`. Also `/install-plugin`. Docs: "The prompt is pre-filled but not submitted automatically."                    |

### Prompt handling

- `createPanel(sessionId, initialPrompt, ...)` passes the prompt to the webview. In the webview, the prompt is applied
  with `setInputText(prompt)` then cleared; there is no send call on that path. So it is placed in the input box and not
  submitted (consistent with the docs).
- If the session is already open in a tab (or the sidebar), the extension reveals it and shows "Session is already open.
  Your prompt was not applied - enter it manually." The prompt is lost in that case. Tab labels carry the session
  title, not its id; see "Sessions that are already open" below for how this is handled.

### Session id and working directory

- Session ids are validated as UUIDs by the extension (`qC`), matching our `isSessionId`.
- Resume is relative to the folder open in the window: docs say the `session` parameter resumes "from the folder open in
  VS Code", and, from Claude Code 2.1.300, a session from the main checkout or a worktree of that folder's repository.
  If the session is not found "a fresh conversation starts instead". In code, an unlisted session id goes through
  `resolveSession`, which only locates transcripts in other worktrees of the same repository; otherwise it returns
  nothing and the webview starts blank. There is no argument to give a cwd.
- Consequence: a session linked to a folder that is not the workspace (and not a worktree of it) cannot be resumed
  reliably in the extension. The terminal path starts `claude` in the linked folder and works.

### Other

- `claudeCode.useTerminal` (boolean, default false): "Launch Claude in the terminal instead of the native UI". The
  open commands above still open the native UI regardless.
- `claudeCode.preferredLocation`: `sidebar` or `panel`. `primaryEditor.open` ignores it and opens an editor tab.

### Not verified

- Behaviour at runtime in Antigravity or VS Code: the command call, the tab, the prefilled text, the already-open
  message and the fresh-conversation fallback are read from code and docs only.
- Other versions: the commands and arguments are not a documented API (only the URI is). Checked on 2.1.332 only.
- Whether the Claude Code extension's webview is visible to the remote/UI split in remote windows.

## Decisions

1. **Use `executeCommand('claude-vscode.primaryEditor.open', sessionId, prompt)`**, not a URI. The URI scheme differs
   between forks (`vscode://`, Antigravity's own scheme) and a URI would put comment text into a URL. The command is the
   one the documented URI handler delegates to, so it is the most stable surface, takes the prompt as a plain string
   argument (no shell, no URL), and does not change the user's `preferredLocation` setting.
2. **Detection**: `extensions.getExtension('anthropic.claude-code')`; if not active, `activate()` it (failure means
   "not active"); then `commands.getCommands(true)` must contain the command. Any failed step falls back to a terminal.
3. **Prompt**: placed in the input box, never submitted (verified in code). `seedMode` is honoured: `terminalText` and
   `argument` both mean "input box"; `clipboard` opens the tab and copies the text (after the open succeeded);
   `none` opens only. The text is the existing sanitized prompt from `buildPrompt`; the session id is checked as a UUID
   and lower-cased; no flags exist on this path.
4. **Modes** (`bitbucketPr.claude.openIn`, machine-scoped):
   - `auto`: extension when usable, except when the extension is itself in terminal mode or the linked folder is outside
     every workspace folder (then a terminal, with an info notice for the folder case).
   - `extension`: extension whenever it can be used; opens even for a folder outside the workspace and warns that a
     fresh conversation may start.
   - `terminal`: previous behaviour, never probes the extension.
   - Always terminal: no linked session ("continue latest" has no extension equivalent), invalid id.
5. **Layering**: all decisions live in `src/session/openTarget.ts` (no `vscode` import, port interface for the
   extension). `src/claudeExtension/vscodePort.ts` is the thin adapter. `src/commands/session.ts` builds the prompt,
   asks `openInClaudeExtension`, and on a terminal result runs the unchanged terminal path (directory check, launch plan).

## Tests

`test/unit/session/openTarget.test.ts`: mode x availability x failure matrix with a fake port (not installed, inactive,
command missing, command rejects, terminal mode, no session, invalid id, extension in terminal mode, cwd outside
workspace in `auto` and `extension`, seed modes, clipboard failure, id normalization, no calls in terminal mode).
`test/unit/config/parse.test.ts` and `test/unit/manifest.test.ts` cover the setting.

## Sessions that are already open (added 2026-12-01, Claude Code 2.1.333)

Trigger: with the session already open in a tab, `primaryEditor.open(sessionId, prompt)` focused the tab, showed
"Session is already open. Your prompt was not applied" and the attached comments never reached the input, while this
extension claimed they were there. Everything below was read from `extension.js` and `webview/index.js` of
2.1.333 (installed next to 2.1.332; the relevant code is identical in 2.1.332) and from the Antigravity IDE 1.107.0
workbench (`resources/app/out/vs/workbench/workbench.desktop.main.js`). Nothing was run.

### Where the prompt is dropped

- `createPanel(sessionId, prompt, ...)` (what `primaryEditor.open` calls): when `sessionPanels` has the session it
  calls `reveal()` and, only if a prompt was passed, shows the notice (`uC`) and returns `{ startedInNewColumn: false }`
  without `createdPanel`. The same happens when the sidebar chat holds the session (`showSessionInSidebar`) and for a
  restored tab that is not revived yet (`revealRememberedTab`). **With no prompt there is no notice**: the call is a
  pure "reveal this session".
- `claude-vscode.primaryEditor.open` is registered as `async (sessionId, prompt) => { await createPanel(...) }`, so the
  command returns `undefined` for both cases. No result can tell the caller whether the prompt was applied.
- `takesPrompt(sessionId)` (the check the URI handler uses) is a method of an internal object, not a command. The
  URI path (`SQe`) ends the same way for an open session: `showNotApplied`. It is no better than the command.

### Every way to put something into an existing session's input

| Mechanism                                            | Arguments                                         | Behaviour (verified in code unless noted)                                                                                                                                                                                                                                                                                                                                                      |
| ---------------------------------------------------- | ------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `claude-vscode.addToChat`                            | `(uri: Uri, uris?: Uri[])` (also tree item args)  | Builds `@path` mentions from `file://` or `vscode-remote://` URIs (path made relative to a workspace folder when inside it; absolute otherwise; quoted when it has spaces). Refuses paths with `#` or `"` and shows a warning. No workspace restriction. Then the mention is delivered (see below).                                                                                            |
| `claude-vscode.insertAtMention`                      | none                                              | Mention of the **active text editor** file (`@rel/path`, `#L1-5` for a selection). Does nothing without a text editor. Not usable for a file we choose.                                                                                                                                                                                                                                       |
| `claude-vscode.focus`                                | none                                              | Delivers `""` (or the active editor's selection as a mention) the same way: an empty mention only focuses the chat input. If the active text editor has a non-empty selection it @-mentions it, so it must not be called blindly.                                                                                                                                                              |
| `claude-vscode.blur`                                 | none                                              | `workbench.action.focusFirstEditorGroup`.                                                                                                                                                                                                                                                                                                                                                      |
| `claude-vscode.focusLastMessage`                     | none                                              | Focuses the last message of one chat surface; notice "No open Claude Code conversation to focus." when there is none.                                                                                                                                                                                                                                                                         |
| `claude-code.insertAtMentioned`                      | none                                              | The terminal-CLI variant (`nativeAtMentionCallback`, `@file#L1-5` of the active editor). Not for the chat webview.                                                                                                                                                                                                                                                                            |
| `claude-vscode.sidebar.open`                         | `({ prompt })`                                    | Parks `{ sessionId: undefined, initialPrompt }` for the **sidebar** surface (`activate_session`). Cannot address a session or a tab.                                                                                                                                                                                                                                                          |
| `claude-vscode.primaryEditor.open` / `editor.open`   | `(sessionId, initialPrompt, ...)`                 | Applies the prompt only to a **new** panel (`setupPanel(..., prompt)`). Dropped when the session is open (above).                                                                                                                                                                                                                                                                             |
| `editor.action.clipboardPasteAction` (VS Code core)  | none                                              | In the workbench the `webview` implementation does `activeWebview.paste()` when `activeWebview.isFocused` (Antigravity 1.107.0, `OXe(iK, t => t.paste())`). Pastes the clipboard into whatever the focused webview element accepts. Not Claude specific.                                                                                                                                       |
| URI `vscode://anthropic.claude-code/open?session&prompt` | query                                          | Same `createPanel` call; same outcome for an open session.                                                                                                                                                                                                                                                                                                                                     |

**No command sets or appends free text in an existing session's input.** The webview does have `setInputText` and a
`text` + `attachment` form of `insert_at_mention` (used by `addCellToChat`), but they are reachable only through the
host's internal comms object.

How a mention is delivered (`upr`, `deliverAtMentions`, `z4`, webview `insert_at_mention`):

1. All visible chat surfaces (editor tabs and the sidebar chat) receive it. There is no way to address one session.
2. If no chat is visible, the **last created** chat surface is revealed and receives it, which may be another session.
3. If none exists, the mention is stashed and a new chat is opened.
4. In the webview: visible -> `insertAtMention(text)` at the cursor of the input, focusing it; not visible -> queued and
   applied when the webview reports visibility (within a short freshness window).

Consequences for this extension: the chat of the right session must be visible and settled before the mention is sent
(otherwise it may go to a different session), and visibility reaches the extension host a moment after `reveal()`.

### Detecting that a session is open

- Claude Code's own test for "this is one of our tabs" (`bl`):
  `tab.input instanceof TabInputWebview && tab.input.viewType.includes("claudeVSCodePanel")`. VS Code prefixes webview
  panel view types with `mainThreadWebview-` in `tab.input.viewType` (Antigravity `webviewPanelViewType`), hence
  `includes`. The panel is created with `createWebviewPanel("claudeVSCodePanel", ...)`.
- Tab label = session title cut to 25 characters (`hbe`: more than 25 characters become the first 24 plus an ellipsis),
  or `Claude Code` when no title is known yet. Claude Code matches labels to titles the same way (`gbe`: equal after
  collapsing whitespace, or the label ends with an ellipsis and the title starts with its text). The title is the one
  Claude Code lists for the session (custom title, AI title, prompt), which can differ from the title this extension
  stored when the session was linked, and changes over time. **A label match is therefore good evidence; no match is no
  proof** (renamed session, sidebar chat, restored tab, link made from a description marker without a title).
- A session open in the sidebar chat has no tab at all.

### Decision

1. Before opening, list Claude Code tabs. A label match means "open": call `primaryEditor.open(sessionId)` **without** a
   prompt (pure reveal, no Claude Code notice). Otherwise call it with the prompt and count the tabs afterwards: a new tab
   means a new panel was created and the prompt is in its input (`setupPanel`). No new tab means the session was open
   (tab, sidebar or restored tab) and the prompt was dropped.
2. In both "open" cases: copy the full prompt to the clipboard (always), wait until a Claude Code tab is the active editor
   (preferring the label match) plus a 350 ms settle, then by `bitbucketPr.claude.alreadyOpenDelivery`:
   - `mention` (default): write the prompt to `<globalStorage>/attached-comments/<ws>-<repo>-pr<id>-<timestamp>.md`
     (mode 0600, directory 0700, files older than 7 days deleted on the next write; outside the repository and the
     workspace) and call `claude-vscode.addToChat(Uri.file(path))`. Skipped when the path contains `#` or `"`, when the
     command is missing, or when no Claude tab was confirmed active.
   - `paste`: only when a Claude tab is the active editor: `claude-vscode.focus` (skipped when the active text editor
     has a selection) and `editor.action.clipboardPasteAction`. Opt-in because a paste with the wrong focus would land in
     another input.
   - `clipboard`: nothing more.
3. Nothing is submitted, no text goes on a command line, the text is the existing size-capped and sanitized prompt.
4. Delivery to an open session is **never reported as confirmed**: the notice lists what was requested, attachments are
   kept and the notice offers "Clear attached comments now".

### Not verified (cannot run the IDE here)

- Whether `addToChat` with a file outside the workspace puts a mention in the input of the focused session, and whether
  Claude Code then reads the file without a permission prompt (the CLI side was not inspected).
- Whether `reveal()` followed by the 350 ms settle is enough for `panel.visible` to be true in the extension host, and
  how the tab label looks for a session whose title is still loading (`Claude Code`).
- Whether `clipboardPasteAction` reaches Claude's contenteditable input after `claude-vscode.focus`.
- Whether the tab count really stays flat when the session is held by the sidebar chat or a restored tab.
- Other Claude Code versions: none of these commands is a documented API.


## Starting a NEW session (report 11)

Entry points: `bitbucket-pr.startNewSession`, the first row of the link picker, and the "Link existing session... / Start new
session" choice in Open Claude Code Session and Send Attached Comments to Claude. All converge on `runNewSession`
(`src/commands/newSession.ts`), which only orchestrates; every decision is in vscode-free modules.

| Concern            | Module                               | Decision                                                                                                                                                                                                                                  |
| ------------------ | ------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Folder             | `session/newSessionFolder.ts`        | Workspace folder whose Bitbucket remote (`git config`, via `git/gitCli.ts`) is the PR repository, `origin` preferred. One match is used, several or none go to a QuickPick.                                                              |
| Branch             | `git/branchSwitch.ts`, `git/gitCli.ts` | Differs -> modal. Offer `git fetch <remote> <branch>` + `git checkout [-b ... --track]` only when tracked files are clean, a remote points at the PR repo and branch/remote names pass a conservative allow-list. Never force, stash, reset. |
| Prompt             | `session/newSessionPrompt.ts`        | Context block + existing `buildPrompt` output (attached, else unresolved), whole text under `seedMaxChars`. No comments: context + `My request: (...)` placeholder.                                                                      |
| Seed mode          | `newSessionSeedMode`                 | `argument` -> `terminalText` (an argument is submitted by `claude`), `none` -> `clipboard` (keep the PR context).                                                                                                                         |
| Extension tab      | `session/newSessionTarget.ts`        | `claude-vscode.primaryEditor.open(undefined, prompt)`: in 2.1.334 `createPanel(undefined, ...)` skips the resume branch and creates a new panel. It has no folder argument, so `auto` requires the PR folder to be the first workspace folder; else terminal. |
| Terminal           | `session/launchPlan.ts`              | `claude --session-id <uuid>` (flag listed by `claude --help` 2.1.335), UUID generated by `session/newSession.ts` and validated; direct exec, text never on the command line.                                                             |
| Link (terminal)    | `commands/newSession.ts`             | Saved right after the terminal launched, title `New session for PR #N`. Existing link: modal "replace / keep" first.                                                                                                                     |
| Link (extension)   | `session/newSessionDiscovery.ts`, `commands/newSessionWatchers.ts` | Baseline of transcript ids before opening; poll (5 s, 10 min window) for new transcripts whose cwd is the PR folder / extension folder; after the first hit wait 5 s and rescan. Silent link only for exactly one candidate on the PR branch (and `newSessionAutoLink`); else ask. |

Why a watcher and not a one-shot lookup: Claude Code writes a transcript when the first message is sent, and the prompt is
never submitted for the user, so nothing exists at launch time. Only file names are listed per poll (`snapshotSessionIds`,
`listSessionsSince` parse just the new files), so the cost per poll is a directory scan.

Known gaps: the extension's start folder is read from its code, not observed; a terminal session is linked before Claude has
stored it (closing it without a message leaves a dead link); fork PRs fail the fetch (nothing changes).
