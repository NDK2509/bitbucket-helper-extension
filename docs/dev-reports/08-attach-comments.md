# 08 - Attach comments to the Claude session

User request (verbatim): "Add Attach comment button into the claude session (allow multiple attachments to fix all at 1
time)". Design: `docs/design/attach-comments.md`. Requirements (`docs/requirements/`) were not consulted for a story id;
this is a follow-up to US-023 / report 05. No requirement gaps routed to `ba`, but see "Decisions to confirm".

## What changed (behaviour)

- Thread nodes get an inline **Attach Comment to Claude** (paperclip) button and context-menu entry. Attached threads show
  a blue paperclip icon and `Attached` in the description; the button becomes **Detach Comment from Claude**. Any number
  of threads per PR.
- PR nodes show `N attached` (description and tooltip). PR context menu and palette: **Attach All Unresolved Comments to
  Claude**, **Clear Attached Comments** (menu only while attached), **Send Attached Comments to Claude** (inline button
  only while attached). Palette **Attach Comment to Claude** picks a PR and shows a multi-select list of its threads
  (attached ones ticked; confirm attaches and detaches accordingly).
- **Send Attached Comments to Claude**: nothing attached -> asks "Send all N unresolved thread(s) instead?" (the old
  behaviour, only on yes); no linked session -> runs the Link picker (without "Link and open"; cancel stops everything);
  then opens the session with the existing launcher and one prompt of the attached threads, typed/placed and never
  submitted. Afterwards the handed-over comments are detached when `bitbucketPr.claude.clearAttachmentsAfterSend` (new,
  default true) is on.
- Prompt (shared by Open and Send) rewritten: instruction preamble ("Fix the following N review comments ... Do not push,
  post replies or resolve any thread on Bitbucket without asking me first", plus the untrusted-text warning), threads
  grouped by file, stable numbers `[1]`, `[2]`, anchor, author, comment id, Bitbucket link, replies, `resolved` marker.
  Truncation drops whole threads from the end, lists the dropped comment ids in the text, and a warning names the count;
  dropped threads stay attached.
- State: `AttachmentStore` in globalState key `bitbucketPr.claudeAttachments`, `{ "ws/repo#id": [rootCommentId] }`, ids
  only. Pruned after every successful poll (see design doc for the evidence rules).

## Decisions (and deviations from the brief)

- **No tree checkboxes**: buttons + context menu only. Reasons in the design doc (checkboxes on every node type, they
  take over the click, no palette/context-menu path, extra event plumbing; the buttons match the existing UI).
- **Replies have no attach button**; the thread (root + replies, current at send time) is the unit and the stored id is
  the root comment id. Attaching "just a reply" is not possible.
- **Inline anchor is not a line range**: Bitbucket gives `inline.from` (old file) and `inline.to` (new file), a single
  line. `InlineAnchor` now carries `to` and `from` next to `line`; the prompt prints `line 8 (old file line 6)` etc. The
  brief's "line range from/to" is therefore met as "from/to line", not a start/end range.
- **Send-only tweaks**: `seedMode: none` is treated as `clipboard` (otherwise the comments would never reach Claude);
  an already-open Claude terminal gets the text copied to the clipboard with a notice and attachments are kept.
- **`clearAttachmentsAfterSend` is a setting, not an ask-prompt** (the brief allowed either).
- **PR inline send button only while attached**, to avoid a fourth always-visible icon; the context menu and palette entry
  are always there and handle the nothing-attached case.
- `contextValue` moved from the VS Code provider into `treeModel.contextValueOf` so menu `when` clauses are unit-tested.
  Values: `pr`, `prLinked`, `prAttached`, `prLinkedAttached`, `thread`, `threadAttached`, `reply`, `group`, `more`.
- The "Open Claude Code Session" command on a thread node now seeds that thread via the new builder (`selected` scope,
  resolved state shown) instead of forcing `resolved: false`.
- Terminal clipboard notice text made generic ("The comments were copied...").

## Files

New: `src/session/attachments.ts`, `src/commands/attachments.ts`, `test/unit/session/attachments.test.ts`,
`docs/design/attach-comments.md`.
Changed: `src/session/prompt.ts`, `src/commands/session.ts` (extracted `pickAndLinkSession`, `launchClaudeSession`,
`sessionsAllowed`, `promptPr`), `src/commands/index.ts`, `src/controller.ts`, `src/views/treeModel.ts`,
`src/views/prTreeProvider.ts`, `src/config/settings.ts`, `src/api/types.ts`, `src/api/mappers.ts`,
`src/terminal/claudeTerminals.ts`, `package.json`, `README.md`, tests (`prompt`, `treeModel`, `manifest`, `mappers`).

## Verification (real runs, in /home/kynguyen/Projects/bitbucket-ext)

| Command                | Result                                                                |
| ---------------------- | --------------------------------------------------------------------- |
| `npm run typecheck`    | passed, no errors                                                     |
| `npm run lint`         | passed, no findings                                                   |
| `npm run compile`      | passed (typecheck + esbuild, `dist/extension.js` 189.7kb)             |
| `npm run format:check` | "All matched files use Prettier code style!"                          |
| `npm test`             | 32 files, 466 tests passed (was 437 before this change)               |

New unit coverage: store (multi-attach, per-PR separation, toggle, detach/clear, persistence across a new store, ids-only
storage, damaged values, per-PR cap), pruning (gone comments/PRs, empty entry removal, no write when unchanged, failed or
unpolled repos kept, truncated lists kept, replies vs roots), prompt (golden grouped text, several attached incl. resolved,
deterministic numbering, anchors, truncation + dropped-id listing + list cap, first-thread-too-big, hostile text cannot
forge `## ` / `[n]` lines), tree model (counts, markers, resolved-but-attached stays visible, stale ids, context values),
manifest (commands, palette, inline slots, setting, README), and a test that evaluates every menu `when` against every
context value.

`scripts/build-vsix.sh` was not run; nothing was committed.

## Not verified

- Nothing ran inside VS Code / Antigravity: inline button visibility and swap, paperclip icon, the palette multi-select,
  Link-then-send, extension-tab and terminal launch, clipboard fallback and clearing after send are only type-checked and
  covered by tests of their pure parts (`src/commands/*.ts` has no unit tests; it needs the VS Code API).
- "Delivered" for clearing is inferred: for an extension tab that is already open, Claude Code discards the prompt without
  telling us, so those attachments would still be cleared. Typed terminal text is sent after `seedDelayMs` and could be
  lost if Claude exits first. Mitigation: keep `clearAttachmentsAfterSend` off if this matters.
- Whether Bitbucket really sets both `from` and `to` on context lines is from the API docs, not observed.

## Notes

- `docs/requirements/01..05` showed as modified in `git status` that I did not touch (another agent, probably `ba`,
  was editing them); left as they are.
- Ideas not done: multi-select in the tree (`canSelectMany`) to attach several threads with one click; attaching a single
  reply; per-comment "send just this" shortcut.

## Decisions to confirm

- Is thread-level (no per-reply) attachment acceptable?
- Keep the PR-level inline send button hidden until something is attached?
