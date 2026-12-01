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
  Your prompt was not applied - enter it manually." The prompt is lost in that case; we cannot detect it beforehand
  (tab titles do not carry session ids).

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
