# Bitbucket PR Assistant

Watch Bitbucket Cloud pull requests and review comments from the VS Code sidebar, and jump back into the
Claude Code session that created a PR to fix its comments.

This is an MVP. It is **read-only against Bitbucket** (it never posts, resolves, approves or merges) and
it never starts Claude Code or sends text to it without you clicking a command.

## What it does

- Polls Bitbucket Cloud on an interval (default 120 s) for the repositories you list **and**, by default,
  finds the open pull requests you authored in every workspace you belong to (see _Finding all my pull
  requests_ below).
- Shows an Activity Bar view **Bitbucket PRs**: _Authored by me_ and _Reviewing_ groups, each PR with its
  comment threads (file and line for inline comments, "General" otherwise, replies nested).
- Marks new PRs and new comments (text marker plus colour), shows an unread badge, and raises one summary
  notification per poll when the view is not visible.
- Puts a **status dot** on every PR that needs you or is done (see _Status dots_).
- **Open Claude Code Session** on a PR or comment: resumes the linked session as a new tab of the Claude Code
  extension when it is installed (otherwise in an integrated terminal named `Claude: PR #<id>` running
  `claude --resume <session-id>`), with the unresolved comments placed in Claude's input **without pressing
  Enter**. You review the text and send it yourself. See _Where the session opens_.
- **Start New Claude Session** for a PR that has none, in the folder of its repository, with the PR context and
  comments typed into Claude's input (never submitted) and the new session linked. See _Start New Claude Session_.
- **Attach** specific comments (one by one, or all unresolved) and **send them to Claude together** so it fixes
  them all in one go. See _Attaching comments for Claude_.

## Setup

1. Install the extension (`.vsix` via `npm run package`, or press F5 in this repo to try it).
2. Create an Atlassian API token for Bitbucket with the **minimum read-only scopes**:

   | Scope                        | Needed for                                                                                     |
   | ---------------------------- | ---------------------------------------------------------------------------------------------- |
   | `read:user:bitbucket`        | Sign-in check and finding your account (`GET /user`).                                          |
   | `read:pullrequest:bitbucket` | Listing pull requests and comments.                                                            |
   | `read:workspace:bitbucket`   | Optional: listing your workspaces so your authored PRs are found automatically (discovery).    |
   | `read:repository:bitbucket`  | Only if Bitbucket answers 403 for a repository (not yet verified either way; see limitations). |

   Only read scopes are ever needed. Without `read:workspace:bitbucket` the extension tells you once and
   keeps polling the repositories you listed.

3. Run **Bitbucket PR: Sign In**. Enter your Atlassian account email and the token. Leave the email
   empty to send the token as a Bearer token instead (Atlassian documents both forms). The credentials are
   checked with `GET /2.0/user` and stored only in VS Code SecretStorage.
4. Optional with discovery on: run **Bitbucket PR: Add Repository to Watch** (or edit
   `bitbucketPr.repositories`) for repositories where you are a reviewer. Repositories found in the
   workspace's git remotes are offered first; you can also type `workspace/repo_slug`.

If nothing is configured and the workspace has a Bitbucket remote, the extension asks once whether to watch
it. App passwords are not supported (Atlassian is retiring them).

## Finding all my pull requests

Bitbucket Cloud has no "my pull requests" endpoint, so discovery works per workspace.
`bitbucketPr.discovery.mode` chooses the sources:

- `explicit`: only `bitbucketPr.repositories`, exactly like earlier versions. No discovery request is made.
- `auto`: only discovery; `bitbucketPr.repositories` is ignored (not changed or deleted).
- `both` (default): the listed repositories plus discovery. A PR found by several sources is shown once.
  Role precedence is Authored by me, then Reviewing.

What discovery covers today:

- **Authored PRs: yes.** Your workspaces are listed once (`GET /user/workspaces`, cached for
  `bitbucketPr.discovery.repoListTtlHours`, default 24 h; identifiers only) and each poll makes one request
  per workspace (`GET /workspaces/{workspace}/pullrequests/{your uuid}`) for your open PRs.
  Comments, unread markers and notifications use the same code path as listed repositories.
- **Reviewer PRs: only in repositories you list.** Finding every repository where you were added as a reviewer
  needs one request per repository and is not built yet.
- PRs in workspaces you are not a member of (for example a fork PR into someone else's repository) are not
  found by discovery; add that repository to `bitbucketPr.repositories`.

Behaviour to know about:

- **First visit is silent.** The first time a workspace is queried (first run, switching modes, a new
  workspace) its existing PRs and their comments are marked read; only later PRs and comments are new.
- **First-run notice.** When discovery finds your workspaces you get one notification with the choices
  _Choose workspaces_ (opens the settings) and _Use explicit only_. It is shown again only if the workspace
  count changes by more than 50%.
- **Missing scope.** If Bitbucket answers 403 for the workspace list, discovery switches itself off for the
  session, the tree shows "Discovery unavailable: missing scope", and one notification offers _Open token
  help_ and _Use explicit only_. After adding the scope to a new token, run **Bitbucket PR: Rescan My
  Workspaces** (or click the status node) to retry without restarting.
- **Cost.** One request per workspace per poll plus the usual requests for listed repositories and changed
  PRs. The explicit-only mode never makes discovery requests.
- **Reviewer role check.** Bitbucket documents that pull request lists leave out the `reviewers` field. For
  listed repositories the extension therefore asks for each open PR by someone else once (cached until the PR
  changes, at most 25 per poll) to see whether you are a reviewer. While some are still unchecked the tree says
  how many. This is based on the API documentation and has not been confirmed against a live account.

## When no pull request shows up

Run **Bitbucket PR: Diagnose** (command palette, or the view's `...` menu). It is read-only and prints to the
"Bitbucket PR" output channel: the signed-in display name, for each listed repository the result of
`GET repository` and `GET pullrequests`, the PR count, the role decision per PR, and the workspace slugs your
token can see. A repository that fails (404 or 403) also shows up as a warning node in the tree and a WARN log
line with the HTTP status. The workspace slug is the first segment of the repository URL
(`bitbucket.org/<workspace>/<repo>`), not the workspace display name. Each poll also logs, per source, how many
PRs were listed and how they were classified (author / reviewer / needs lookup / filtered out).
A reviewer lookup that fails is retried after 5 minutes rather than remembered as "not a reviewer".

## Linking a PR to a Claude Code session

Resolution order when you open a session (first match wins):

1. **Manual link** - the **Link to Claude Session...** button (link icon) on a PR, its context menu, or the
   command palette (see below).
2. **`Claude-Session: <uuid>` marker** in the PR description (optionally `Claude-Cwd: /abs/path`). The
   directory from a description is only used when it lies inside an open workspace folder.
3. **No link:** **Open Claude Code Session** and **Send Attached Comments to Claude** ask what to do: **Link
   existing session...**, **Start new session** (see _Start New Claude Session_), or (Open only) continue the most
   recent session in the workspace folder with `claude --continue`.

To have Claude Code write the marker when it creates a PR, add this to the repository's `CLAUDE.md`
(`CLAUDE_CODE_SESSION_ID` is observed in Claude Code's tool shell but is not a documented contract, so check
that it is set in your version):

```markdown
When you create a pull request, end the PR description with these two lines:

Claude-Session: $CLAUDE_CODE_SESSION_ID
Claude-Cwd: <absolute path of the current working directory>
```

### Link to Claude Session...

Click the link icon on a PR (or run **Bitbucket PR: Link to Claude Session...**) to list your local Claude Code
sessions and pick the one that created the PR:

- Sessions are read from `~/.claude/projects/*/<session-id>.jsonl` (or `$CLAUDE_CONFIG_DIR/projects`), newest
  first, up to `bitbucketPr.claude.sessionListLimit` (default 200).
- Order: sessions whose git branch equals the PR source branch first (marked **branch match**), then sessions
  run inside an open workspace folder, then the rest by recency. Each row shows the title, the branch and age,
  and the folder (`~` for home). Typing filters on all three. The folder button in the picker title narrows
  the list to this workspace plus branch matches.
- The title is the name you gave the session, else Claude's generated title, else your first prompt (one line,
  at most 80 characters).
- **Enter session ID manually...** (last row, always visible) takes a pasted UUID. If that session is known
  locally its folder is filled in, otherwise you pick the folder.
- A confirmation dialog then offers **Link** or **Link and open** (which resumes the session right away).
  The PR node shows `Claude: <title>` and its tooltip the full title. **Unlink Claude Code Session** (context
  menu on a linked PR) removes a manual link.
- Only the first and last 128 KB of each transcript are read, on your machine. Nothing is sent anywhere, no
  session text is logged, and only titles appear in the list. The saved link keeps the session UUID, folder
  and that title in VS Code's extension storage.
- The transcript layout is an observed Claude Code detail (checked on 2.1.318), not a documented contract. If
  it changes, the list may be empty or poorly titled; manual UUID entry keeps working.

### Start New Claude Session

When a PR has no Claude session yet, start a fresh one for it. It is always user-triggered: nothing is started,
typed or linked without you clicking, and **nothing is ever submitted** (you press Enter yourself).

Entry points:

- **Bitbucket PR: Start New Claude Session** (command palette, PR context menu, and an inline button on PRs that have
  no link).
- The first row of the link picker, **Start a new Claude session for this PR**.
- **Open Claude Code Session** and **Send Attached Comments to Claude** on a PR without a link offer **Link existing
  session...** and **Start new session**. Closing the notice cancels.

What happens:

1. If the PR already has a link, a modal asks whether to start anyway and **replace the link** or **keep it**. A link
   is never replaced silently.
2. **Folder:** the open workspace folder whose git remote (`git config`, no shell) is this PR's Bitbucket
   repository is used. With several matching folders, or none, you pick one in a list (or browse for another).
3. **Branch:** if that folder is on another branch than the PR's source branch you get a modal warning. When it is
   simple and safe (the tracked files have no uncommitted changes, a remote points at the PR repository, the branch
   name is ordinary) it offers, after showing the exact commands, `git fetch <remote> <branch>` followed by
   `git checkout <branch>` (or `git checkout -b <branch> --track <remote>/<branch>`). No force flags, no stash, no
   reset; an existing local branch is checked out as it is (not updated). Otherwise it only warns and you choose
   **Start anyway** or cancel. The tree is never changed without that confirmation.
4. **Text:** the session starts with a short PR context block (title, URL, repository, source -> destination
   branch, and an instruction to check the checked-out branch and not to post to Bitbucket without asking), followed
   by the attached comments, or else the unresolved comments, built like every other prompt (same sanitizing, numbering
   and `bitbucketPr.claude.seedMaxChars` cap, which covers the whole text). With no comments the text ends with
   `My request: (type it here, for example "Review this pull request")`; replace that line with what you want.
   The text is typed (or copied) like `seedMode` says, except that `argument` is treated as `terminalText` here
   (passing it as an argument would submit it) and `none` as `clipboard` (so the session keeps its PR context).
5. **Where:** per `bitbucketPr.claude.openIn`. `auto` opens a new tab of the Claude Code extension
   (`claude-vscode.primaryEditor.open` without a session id) when it is usable and the PR's folder is the first
   workspace folder (the folder the extension starts in; it cannot be told another); otherwise a terminal runs
   `claude --session-id <fresh uuid>` in the PR's folder, started directly without a shell, with no bypass flags.
   `extension` uses the extension whenever it can and warns if its folder differs; `terminal` always uses a terminal.
6. **Link:** in a terminal the session id is chosen by this extension, so the link (title `New session for PR #N`)
   is saved at once and **Open Claude Code Session** resumes it later. A session is only stored by Claude Code
   after you send your first message, so resuming before that finds nothing. For an extension tab the id is unknown,
   so the extension watches Claude Code's transcript directory for up to 10 minutes (reading only file names, and for
   new files the folder, branch and title). It links silently only when exactly one new session appeared, in the
   PR's folder, on the PR's source branch (the notice has an **Unlink** button); otherwise it asks, with a **Link this
   session** button or a list when several appeared. With `bitbucketPr.claude.newSessionAutoLink` off it always asks.

### Where the session opens

`bitbucketPr.claude.openIn` (machine-scoped) decides:

- `auto` (default): a new session tab in the official Claude Code extension (`anthropic.claude-code`) when it is
  installed, active and provides its open command; otherwise an integrated terminal.
- `extension`: try the extension first even where `auto` would not (see below); fall back to a terminal when it
  cannot be used.
- `terminal`: always an integrated terminal.

The extension is driven with `vscode.commands.executeCommand('claude-vscode.primaryEditor.open', sessionId, prompt)`,
the command behind its documented `vscode://anthropic.claude-code/open?session=...&prompt=...` link. The prompt is
placed in the tab's input box and never submitted. `seedMode` still applies: `clipboard` opens the tab and copies the
text, `none` opens it without text.

**When the session is already open** (editor tab, side bar or a restored tab), Claude Code only focuses it and
drops the text, and it gives the caller no signal. The extension therefore checks first: a Claude Code tab whose
label matches the linked session title counts as open, so the text is not offered to Claude Code at all; otherwise
it is offered and, if no new Claude Code tab appears, the session is treated as already open. In both cases it
focuses the session and hands the text over with `bitbucketPr.claude.alreadyOpenDelivery` (machine-scoped):

- `mention` (default): writes the comments to a private file (`attached-comments/` in this extension's global
  storage, readable by you only, files older than 7 days are deleted on the next write) and asks Claude Code to
  @-mention it in the focused chat. Claude Code may ask permission to read it because it is outside the workspace.
- `paste`: asks the editor to paste the clipboard into Claude's input. It only works when the input has focus,
  which cannot be confirmed, and it is skipped unless a Claude Code tab is the active editor.
- `clipboard`: only focuses the tab.

In every case the **full prompt is also copied to the clipboard** and nothing is ever submitted. The notice says
exactly what was requested (for example "Session already open: focused it, asked Claude Code to add an @-mention of
...md, copied the full prompt to the clipboard. Prompt copied - paste (Ctrl+V) into the Claude input if it is not
shown.") and never claims the text is in the input, because that cannot be observed. Claude Code hands an
@-mention to every visible Claude Code chat, so another chat visible at the same time gets it too.

A terminal is used instead, with a notice where it is not obvious, when: no session is linked ("continue latest" has no
extension equivalent), the extension is missing, inactive or lacks the command, its command fails, or (in `auto`
only) the extension is in terminal mode (`claudeCode.useTerminal`) or the linked folder is outside the open
workspace folders. The extension resumes sessions from the folder open in the window (and, from Claude Code 2.1.300,
worktrees of its repository), so it would start a fresh conversation for a session that ran elsewhere.

Claude Code resumes sessions per working directory, so the terminal starts in the linked directory.
If the session cannot be resumed, Claude exits and the extension tells you; use the continue fallback or
link another session.

### Attaching comments for Claude

Instead of seeding every unresolved comment, pick the ones you want fixed together. The list is per PR, local
to your machine and keeps comment **ids only** (no text) in VS Code's extension storage, so it survives a
restart.

| Where                                         | Action                                                                                                                                                                                 |
| --------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Comment thread, inline paperclip button       | **Attach Comment to Claude**. An attached thread shows a blue paperclip icon and `Attached` in its description; its button becomes a cross that runs **Detach Comment from Claude**.   |
| Comment thread, context menu                  | The same attach / detach entry.                                                                                                                                                        |
| PR, context menu or palette                   | **Attach All Unresolved Comments to Claude**, **Clear Attached Comments** (only while something is attached), **Send Attached Comments to Claude**, **Copy Attached Comments Prompt**. |
| PR, inline send button (only while attached)  | **Send Attached Comments to Claude**. The PR description shows `N attached`.                                                                                                           |
| Command palette: **Attach Comment to Claude** | Pick a PR, then tick any of its threads in one multi-select list (attached ones start ticked; unticking detaches).                                                                     |

A thread is the unit: attaching a thread attaches its root comment, replies included (replies added later are
sent too), whether it is resolved or not (the prompt shows `resolved`). Replies have no button of their own.
Attached resolved threads stay visible even with `bitbucketPr.hideResolved` on, so you can detach them.

**Send Attached Comments to Claude** then:

1. If nothing is attached, asks whether to send all unresolved threads instead (nothing is sent without that
   answer). Without any unresolved thread it just says so.
2. If the PR has no linked Claude session, offers **Link existing session...** (the link picker) or **Start new
   session** (see _Start New Claude Session_; the attached comments become its first prompt). Closing the notice
   or cancelling the picker stops the whole command.
3. Opens the linked session like **Open Claude Code Session** does (extension tab or terminal per
   `bitbucketPr.claude.openIn`), with one prompt containing all attached comments, **typed into Claude's input
   and not submitted** (in a new tab or a terminal). If the chosen `seedMode` is `none` the text is copied to the
   clipboard instead. If the session was already open in a Claude Code tab, see _Where the session opens_; if its
   terminal was already open, the text is copied (nothing could be typed there).
4. Detaches what was handed over when `bitbucketPr.claude.clearAttachmentsAfterSend` is on (default), but only when
   the text is known to have reached Claude's input or the clipboard by `seedMode`. When the session was already
   open the delivery cannot be confirmed, so the attachments are **kept** and the notice offers **Clear attached
   comments now**. Nothing is cleared either when Claude Code could not be started.

**Copy Attached Comments Prompt** (PR context menu and palette) copies the same prompt without opening anything, so
you can always paste it into a Claude input yourself. With nothing attached it offers the unresolved comments.

The prompt starts with an instruction ("Fix the following N review comments ... do not push, post replies or
resolve any thread without asking me first"), then lists the comments **grouped by file** (files in path order,
threads by line, general comments last). Each entry has a stable number (`[1]`, `[2]`, ... so you can say
"comment 2"), its anchor, author, comment id, Bitbucket link and replies:

```text
## src/a.ts
[1] line 7, Alice, comment id 3
    Null check missing
    reply from Bob (id 4): Agreed
```

Bitbucket anchors an inline comment to **one line** (`to` in the new file, `from` in the old file), not a
range, so the prompt says `line 7`, `line 8 (old file line 6)` or `old file line 3 (removed side)`. If the text
would exceed `bitbucketPr.claude.seedMaxChars`, whole threads are dropped from the end, the prompt lists the
dropped comment ids and a warning is shown; dropped comments stay attached. A comment that disappears from
Bitbucket (or a closed or merged PR) is removed from the list at the next successful poll; a repository that
failed to load never causes pruning.

## Status dots

Each PR in the sidebar carries at most one dot. Colour is never the only signal: hover the PR and the first
tooltip line reads `Red dot - 2 unread comments`, `Yellow dot - merge conflict`, `Green dot - you approved this PR`
and so on, followed by `Also: ...` lines for reasons a stronger dot hid, and facts such as `You requested changes`
or `Review status not loaded yet`. Screen readers get the title plus the reasons. Precedence is **red > yellow >
green**; no dot means nothing applies. A status dot replaces the PR's own icon (a draft is named in the tooltip).

| Dot            | PRs you review                                                                                                                      | PRs you authored                                                                                                               |
| -------------- | ----------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| **Red dot**    | Unread comments from other people, unless you approved the PR (then green wins). _Mark as read_ (or clicking the thread) clears it. | The same: unread comments from co-workers.                                                                                     |
| **Yellow dot** | The PR is new to you (not opened yet), or you have neither approved nor requested changes.                                          | A merge conflict, or the PR is new to you (rare: your own PRs are marked read on first sight).                                 |
| **Green dot**  | You approved, whatever is unread or new.                                                                                            | Ready to merge: your merge-ready rule is met (see below), nobody requested changes, and the conflict state is known and clean. |
| none           | You requested changes, or your review state is not known yet.                                                                       | Nothing applies, a draft, or approvals or conflicts are not known yet (unknown is never shown as green).                       |

**PRs you approved.** Once you approved a PR you review, the dot is always green, even when comments or the PR
itself are still unread and whenever those comments were written. The tooltip says what the green hides, for
example `Green dot - you approved; 2 unread comments not counted`. The comments stay marked as new in the tree, in
the PR's `● N new` count and in the unread badge, and notifications are unchanged; only the dot ignores them.
Asking for changes shows no dot of its own, and unread comments then turn it red. If your approval is not known yet
(`Review status not loaded yet`) the dot is never green. **PRs you authored** are not affected: any unread comment
from a co-worker stays red, because you have to answer it.

Merge-ready (green on your own PR) is a rule you set yourself. It looks at approvals and conflicts only; it does
not check builds, tasks or branch restrictions, so Bitbucket can still refuse the merge. The tooltip states the
rule and what is missing, for example `Rule: 2 approvals incl. Rikai.Thoan` and
`Waiting for: Rikai.Thoan, 1 more approval`. A PR is merge-ready when all of these hold:

- at least `bitbucketPr.mergeReady.minApprovals` people approved (default `2`). It is a **total**: it counts
  everyone who approved except you and the PR author, **including** the required approvers;
- every person in `bitbucketPr.mergeReady.requiredApprovers` approved (default `["Rikai.Thoan"]`). An entry
  matches an approver's nickname, display name, Atlassian account id or uuid, ignoring case; blanks and duplicates
  are ignored. Bitbucket shows the display name in its UI; if a name does not match, pick the person with the
  command below or copy the nickname from their profile. The tooltip says `No participant matches: X` when
  nobody on the PR matches a name you are waiting for;
- (per-repository rules only) at least one of the people in `anyOf` approved;
- nobody requested changes, the conflict state is known and clean, and the PR is not a draft.

If `minApprovals` is lower than the number of people you name, the number of people is used. A rule that asks for
nothing, a deprecated setting, an invalid per-repository entry or yourself as a required approver is reported as
one warning row at the top of the sidebar ("Merge-ready rule needs attention"); click it to fix the rule. These
rule settings live in your user settings; a workspace cannot change them.

**Set it from a picker.** Run **Bitbucket PR: Configure Merge-Ready Rules** (`bitbucket-pr.configureMergeRules`; command palette, the sidebar's `...`
menu, or the **change rule** link at the end of a PR's tooltip). It asks how many approvals, then lets you tick
who must approve from the people already seen on your pull requests' participants (display name and nickname),
or type a name, and writes your user settings. Nothing is sent to Bitbucket. People appear once a poll has
looked the PRs up, so right after startup the list may be short.

**Per repository.** `bitbucketPr.mergeReady.rules` is a list; the first entry whose `repo` matches wins
(`*` matches any characters except `/`, `?` one character, case-insensitive), repositories matching none use
the global values:

```json
"bitbucketPr.mergeReady.rules": [
  { "repo": "acme/payments", "minApprovals": 3, "requiredApprovers": ["Rikai.Thoan"], "anyOf": ["Ann Lee", "Bo"] },
  { "repo": "acme/*", "minApprovals": 1, "requiredApprovers": [] },
  { "repo": "sandbox/*", "minApprovals": 0, "requiredApprovers": [] }
]
```

Omitted `minApprovals` and `requiredApprovers` inherit the global value; `anyOf` ("at least one of these must
have approved", counted in the total) defaults to none; an entry that asks for nothing (the last one) turns
merge-ready off for its repositories.

**Migration from `minOtherApprovals`.** Earlier builds counted approvals from people _beyond_ the required ones.
`bitbucketPr.mergeReady.minOtherApprovals` is deprecated and only read while `minApprovals` is not set: the total
is then `required approvers + minOtherApprovals`, which behaves exactly as before (default `1 + 1 = 2`).
Running **Configure Merge-Ready Rules** sets `minApprovals` and removes your old `minOtherApprovals`.

**Notification.** When a PR you authored becomes merge-ready you get one toast, `PR #12 Title is ready to merge`,
with **Open in browser** and **Dismiss** (several at once share one toast with **Show**). It is shown once per
PR: it fires only when the PR was judged _not_ ready before, is remembered across restarts, and re-arms as soon as
the PR stops being ready (changes requested, approvals reset by a new commit, a conflict, a draft). PRs that are
already ready when the extension first sees them are not announced, and a failed refresh never announces or
re-arms. Turn it off with `bitbucketPr.mergeReady.notify`; `bitbucketPr.notifications` set to `off` or
`commentsOnly` also silences it. Unread comments do not suppress the toast. There is no merge button: nothing is
ever written to Bitbucket.

- `bitbucketPr.mergeReady.requiredOnlyWhenReviewer` (default off), `bitbucketPr.mergeReady.enabled` (default on).
- `bitbucketPr.statusDots.enabled` (default on) turns every dot off and stops the requests below;
  `bitbucketPr.statusDots.style` = `shape` uses a different glyph per colour for colour blindness. The colours are
  the theme colours `bitbucketPr.statusDot.red|yellow|green` (default: the charts palette), so you can override
  them in `workbench.colorCustomizations`.

Where the data comes from, and what it costs (all read-only `GET`, same `read:pullrequest:bitbucket` scope):

- **Approvals** live in `participants[]` of the single-PR response (`GET .../pullrequests/{id}`), which list
  responses omit. One request per PR you review (and, with the merge-ready rule on, per PR you authored) is made
  at most every `bitbucketPr.statusDots.reviewRefreshMinutes` / `bitbucketPr.mergeReady.refreshMinutes` (default
  10 minutes) and when the PR's update time changes, at most 25 per poll. It also reuses the lookup that finds your reviewer
  role. Whether approving in the browser changes the PR's update time is **not verified**, so an approval can take
  up to that interval to show; **Refresh**, revealing the sidebar, or returning to the window after 5 minutes asks again (answers
  younger than 2 minutes are kept except on **Refresh**).
- **Conflicts** (your own PRs only) come from `GET .../pullrequests/{id}/mergeability/checks`: the
  `git_mergeability_check` entry with status FAILED and reason `conflicts` means conflict, PASSED and `clean`
  means no conflict, anything else (UNKNOWN, missing, an error, a 403/429/5xx) means unknown. At most 15 per poll,
  refreshed on the merge interval. A conflict can appear when the target branch moves without your PR changing,
  so it is only as current as that interval. The endpoint is documented in Bitbucket's API reference but has not
  been run against a live account; if it is unavailable your PRs simply never turn yellow-for-conflict or green.
- If a refresh fails the earlier answer is kept for up to three intervals, then becomes unknown (no green).
- Worst case, N reviewed and M authored PRs cost about `N * 6 + M * 12` requests per hour at the defaults.

## Settings

| Setting                                           | Default                 | Notes                                                                                                      |
| ------------------------------------------------- | ----------------------- | ---------------------------------------------------------------------------------------------------------- |
| `bitbucketPr.repositories`                        | `[]`                    | `workspace/repo_slug` entries. Ignored from workspace settings in untrusted workspaces.                    |
| `bitbucketPr.discovery.mode`                      | `both`                  | `explicit`, `auto`, `both`. See _Finding all my pull requests_. Untrusted workspaces cannot set it.        |
| `bitbucketPr.discovery.includeWorkspaces`         | `[]`                    | Workspace slugs to query; empty means all of yours. Untrusted workspaces cannot set it.                    |
| `bitbucketPr.discovery.excludeWorkspaces`         | `[]`                    | Workspace slugs never queried; wins over include. Untrusted workspaces cannot set it.                      |
| `bitbucketPr.discovery.repoListTtlHours`          | `24`                    | Cache lifetime of the workspace list (1 to 168). Rescan refreshes it at once.                              |
| `bitbucketPr.pollIntervalSeconds`                 | `120`                   | Minimum 30. A warning appears when interval and repository count would use most of the hourly API budget.  |
| `bitbucketPr.notifications`                       | `all`                   | `all`, `prsOnly`, `commentsOnly`, `off`. One aggregated toast per poll.                                    |
| `bitbucketPr.hideResolved`                        | `true`                  | Resolved threads stay visible while they hold an unread reply.                                             |
| `bitbucketPr.includeRoles`                        | `["author","reviewer"]` | Which PRs to show.                                                                                         |
| `bitbucketPr.statusDots.enabled`                  | `true`                  | Status dots and the requests they need. See _Status dots_.                                                 |
| `bitbucketPr.statusDots.style`                    | `dot`                   | `dot` or `shape` (a glyph per colour).                                                                     |
| `bitbucketPr.statusDots.reviewRefreshMinutes`     | `10`                    | Minimum 2. How often your approval on reviewed PRs is checked.                                             |
| `bitbucketPr.mergeReady.enabled`                  | `true`                  | Green dot and notification for your own PRs that are ready to merge.                                       |
| `bitbucketPr.mergeReady.minApprovals`             | `2`                     | User settings only. TOTAL approvals (0 to 20), required approvers included; author and you not counted.    |
| `bitbucketPr.mergeReady.requiredApprovers`        | `["Rikai.Thoan"]`       | User settings only. Nickname, display name, account id or uuid, case-insensitive. All must have approved.  |
| `bitbucketPr.mergeReady.rules`                    | `[]`                    | User settings only. Per-repository `{repo, minApprovals, requiredApprovers, anyOf}`; first match wins.     |
| `bitbucketPr.mergeReady.notify`                   | `true`                  | One toast when a PR you authored becomes merge-ready. Needs `notifications` = `all` or `prsOnly`.          |
| `bitbucketPr.mergeReady.minOtherApprovals`        | `1`                     | Deprecated: read only while `minApprovals` is unset, as `required approvers + this`.                       |
| `bitbucketPr.mergeReady.requiredOnlyWhenReviewer` | `false`                 | A required approver who is not a reviewer of that PR is then not required.                                 |
| `bitbucketPr.mergeReady.refreshMinutes`           | `10`                    | Minimum 2. How often approvals and conflicts of your own PRs are checked.                                  |
| `bitbucketPr.claude.command`                      | `claude`                | Program name or path only (machine-scoped). Started directly, without a shell.                             |
| `bitbucketPr.claude.openIn`                       | `auto`                  | `auto`, `extension`, `terminal` (machine-scoped). See _Where the session opens_.                           |
| `bitbucketPr.claude.alreadyOpenDelivery`          | `mention`               | `mention`, `paste`, `clipboard` (machine-scoped): how text reaches a session that is already open.         |
| `bitbucketPr.claude.seedMode`                     | `terminalText`          | `terminalText`, `argument`, `clipboard`, `none`. In the extension tab: text in the input box or clipboard. |
| `bitbucketPr.claude.seedMaxChars`                 | `20000`                 | Whole threads are dropped beyond the cap, with a note.                                                     |
| `bitbucketPr.claude.seedDelayMs`                  | `3000`                  | Wait before typing the seed text so Claude's input is ready.                                               |
| `bitbucketPr.claude.sessionListLimit`             | `200`                   | Newest local sessions the link picker reads (10 to 2000).                                                  |
| `bitbucketPr.claude.clearAttachmentsAfterSend`    | `true`                  | Detach attached comments once delivery to Claude is known (kept when the session was already open).        |
| `bitbucketPr.claude.newSessionAutoLink`           | `true`                  | Link a session started from a PR without asking when unambiguous. See _Start New Claude Session_.          |

Credentials are never settings.

## Privacy and safety

- Network: only `https://api.bitbucket.org/2.0` is contacted, read-only (`GET`). Redirects are not followed
  and `next` links outside that host are refused, so the token is never sent elsewhere. No telemetry.
- Logs (Output channel **Bitbucket PR**) contain counts, repository names, status codes and timings, never the
  token, comment text, titles or code.
- Comment text is untrusted. It is shown as plain text, never executed and never placed in a shell command
  line: Claude Code is started as a program with an argument list. Before the text is typed, control
  characters (including escape sequences) and bidi/zero-width characters are stripped, and the prompt tells
  Claude the comments are untrusted feedback.
- **What reaches Claude:** only when you run _Open Claude Code Session_, _Send Attached Comments to Claude_ or _Start New Claude Session_,
  the PR title, URL, branches and the unresolved (or attached) comment text, authors, ids and links go to _your own_ Claude Code session (typed into its input or the Claude Code tab's input box, or passed/copied per
  `seedMode`). Attaching a comment only records its id locally. Nothing is sent automatically. Claude Code is never started with permission-bypass flags and the
  extension never presses Enter for you.
- Discovery sends nothing but the same read-only `GET` requests to Bitbucket; the workspace cache holds slugs
  and uuids only. Workspace slugs from the API are URL-encoded in every request and shown as plain text.
- Untrusted workspaces: workspace-level repository and discovery settings are ignored, git is not run, and no
  terminal is launched.

## Known limitations

- Several behaviours depend on the live Bitbucket API and Claude Code TUI and were **not verified end to end**
  in this build (no credentials or interactive session available). See `docs/design/spikes.md`.
- Opening in the Claude Code extension relies on its `claude-vscode.primaryEditor.open` command, which is not a
  documented API (only the matching URI link is) and was checked against version 2.1.332 by reading its code, not
  by running it. If it changes, the command check or the call fails and a terminal is used.
- Handing text to an **already open** session (`bitbucketPr.claude.alreadyOpenDelivery`) uses Claude Code's
  `claude-vscode.addToChat` command and the editor's paste command, read from Claude Code 2.1.333 and not run.
  Open-tab detection compares tab labels with the linked session title, which can be stale; when in doubt the text is
  offered to Claude Code and the tab count decides. Whether the mentioned file is readable without a permission
  prompt is unverified. The clipboard copy is the guaranteed path.
- _Start New Claude Session_: the Claude Code extension's start folder (first workspace folder) was read from its
  code, not run, and `claude --session-id` was confirmed only through `claude --help` (2.1.335). The transcript
  watch relies on the observed `~/.claude/projects/<folder>/<uuid>.jsonl` layout; if it changes, nothing is found
  and you link the session by hand. A session started in a terminal is linked before Claude has stored it; if you
  close it without sending a message, the link points at a session that does not exist (unlink it).
  The git commands only run in a trusted workspace and were tested against throw-away repositories, not your remotes
  (a PR from a fork has its branch in the fork, so the fetch from the PR repository's remote fails and nothing changes).
- Typing seed text relies on the Claude Code input accepting a bracketed paste shortly after startup. If the
  text is lost or garbled, set `bitbucketPr.claude.seedMode` to `clipboard` or `argument`.
- Windows: `claude` installed as a `.cmd` shim may not launch via `shellPath`; Linux and macOS are the target.
- Two VS Code windows each poll (and each runs discovery); Bitbucket allows roughly 1,000 requests per hour per
  user.
- Discovery (authored PRs, workspace list, reviewer lookup) is built from Bitbucket's API documentation and
  unit tests with a mocked API; it has **not been run against a live account**. Unverified: whether list
  responses really omit `reviewers`, whether the workspace endpoint accepts the URL-encoded uuid and
  `pagelen=50`, and which rate-limit bucket `/user` and `/workspaces` calls count against. See
  `docs/design/spikes.md` (S7 to S12).
- Status dots (see _Status dots_): approvals, `participants` on the single-PR response and the
  `mergeability/checks` conflict signal follow Bitbucket's API documentation and mocked tests only; whether
  approving changes a PR's update time, and how the checks behave with API tokens, are unverified. The
  poll-interval warning does not count the extra dot requests.
- The poll-interval warning counts listed repositories only, not workspaces.
- After a restart, comments are refetched once per watched PR (the snapshot is not persisted), without
  re-notifying.

## Development

```
npm install
npm run lint && npm run compile && npm test   # all must pass
npm run build        # bundle to dist/ (used by F5)
npm run package      # produces a .vsix with vsce
```

Press F5 (launch configuration **Run Extension**) to start an Extension Development Host.
Layout: `src/api` (Bitbucket client, no VS Code imports), `src/state`, `src/poll` (engine, sources),
`src/discovery` (workspace list cache, filters; no VS Code imports), `src/session`
(link, marker, prompt, launch plan, local session index and ranking; all VS Code free), `src/views`, `src/commands`, `src/terminal`,
`src/auth`, `src/config`. Design notes are in `docs/design/`.
