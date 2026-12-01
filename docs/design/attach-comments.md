# Attach comments to a Claude session

Date: 2026-12-01. Author: `senior-dev`. Request: "Add Attach comment button into the claude session (allow multiple
attachments to fix all at 1 time)".

## Behaviour

- Each comment thread node in the sidebar has an inline **Attach Comment to Claude** button (paperclip). An attached
  thread shows a blue paperclip icon, `Attached` first in its description, and its button turns into
  **Detach Comment from Claude**. Same entries in the context menu. Any number of threads per PR can be attached.
- PR nodes: `N attached` in the description and tooltip; context menu / palette: **Attach All Unresolved Comments to
  Claude**, **Clear Attached Comments**, **Send Attached Comments to Claude**; an inline send button appears only
  while something is attached.
- **Send Attached Comments to Claude** ensures a linked session (otherwise runs the Link picker, without its "Link and
  open" choice), builds one prompt from the attached threads only and opens the session with the existing launcher
  (extension tab or terminal per `bitbucketPr.claude.openIn`). Text is placed, never submitted.
- Nothing attached: a prompt offers "Send all unresolved" (the previous behaviour); without that answer nothing is sent.

## Decisions

| Decision                                                    | Why                                                                                                                                                                                                                                                                                       |
| ----------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Inline buttons + context menu, **not** tree checkboxes      | Checkboxes (`TreeItem.checkboxState`) would appear on every node type (PRs, replies, status rows) unless suppressed per node, take over the click target the tree already uses (mark as read), cannot be driven from the palette/context menu, and need an extra event path. Buttons match the existing link / open / mark-read pattern and the `contextValue` model. |
| Two commands (attach, detach) switched by `viewItem`        | An inline button cannot change icon by itself; `threadAttached` vs `thread` in `when` clauses gives a real toggle and keeps both states testable. `detachComment` is hidden from the palette (needs a node); the palette **Attach Comment** opens a multi-select list that attaches and detaches. |
| Thread is the unit; stored value is the thread **root comment id** | Replies cannot be understood without their root, and later replies should travel with the thread. Replies get no button (deviation from "comment/thread nodes": the top-level node of the tree already is the comment).                                                                  |
| `contextValue` computed in `treeModel.contextValueOf`       | Was set inline in the VS Code provider; moving it to the pure model makes the `when` regexes testable (a test matches every context value against the manifest's menu clauses).                                                                                                        |
| Attachments pruned only on evidence                         | After a successful poll, ids of comments missing from a PR's **complete** comment list, and PRs missing from a repository fetched **without error**, are dropped. Repositories with an error (stale data), repositories not polled (discovery workspace failure) and truncated comment lists never cause pruning. |
| Clear after send only for what was handed over              | `launchClaudeSession` returns true only when the text reached Claude's input (typed, prompt argument, extension tab) or the clipboard per seed mode. Comments dropped by `seedMaxChars` stay attached. The "send all unresolved" fallback attaches nothing, so nothing is cleared.            |
| `seedMode: none` becomes clipboard for Send                 | Sending attached comments without text would resume the session and lose the selection. The existing Open command keeps `none` as is.                                                                                                                                                  |
| Terminal already open: copy to clipboard (Send only)        | Nothing can be typed into a live terminal; the user asked for the comments to reach Claude, so the text is copied with a notice. Attachments stay.                                                                                                                                   |
| One prompt builder for both flows                           | `buildPrompt(pr, threads, max, scope)` with `scope` `unresolved` (filters resolved) or `selected` (keeps every given thread, shows `resolved`). The old format is gone; the golden test was rewritten.                                                                               |
| Prompt anchors: `to` / `from`, not a range                  | Bitbucket's `inline` object has `from` (old file line) and `to` (new file line), not a start/end range. `InlineAnchor` now keeps both next to the old `line`.                                                                                                                        |

## Files

- `src/session/attachments.ts` (vscode-free): `AttachmentStore` (globalState key `bitbucketPr.claudeAttachments`,
  `{ prKey: rootCommentId[] }`, tolerant of damaged values, 500 per PR), `liveViewOf`, `attachedThreads`,
  `unresolvedThreads`.
- `src/session/prompt.ts`: grouped, numbered builder, omission list, `includedRootIds` / `omittedRootIds`.
- `src/views/treeModel.ts`: `attachments` input, `attachedCount` / `attached`, `contextValueOf`.
- `src/views/prTreeProvider.ts`: uses `contextValueOf`, paperclip icon.
- `src/commands/attachments.ts`: five commands. `src/commands/session.ts`: `pickAndLinkSession`, `launchClaudeSession`,
  `sessionsAllowed`, `promptPr` extracted from the former `openClaudeSession`/`linkSession`.
- `src/controller.ts`: owns the store, prunes after each successful poll, feeds the tree.
- `package.json`: 5 commands, menus, setting `bitbucketPr.claude.clearAttachmentsAfterSend`.

## Safety

Attaching records an id locally. Text reaches Claude only when the user runs Send (or Open), is sanitized as before,
never goes on a command line (terminal `argument` mode passes it as an argv element, as before) and is never submitted.
The prompt tells Claude not to push, reply or resolve without asking. The extension still never writes to Bitbucket.

## Not verified

No run inside VS Code: the inline buttons, icon swap, multi-select list, Link-then-send flow, terminal / extension
launch and clearing after send are covered by typecheck and unit tests of the pure parts only.
