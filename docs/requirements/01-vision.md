# 01 - Vision: PR Activity Watcher + Session Connect

Status: draft v1 (BA) - 2026-11-30
Related: [02-user-stories](02-user-stories.md), [03-open-questions](03-open-questions.md), [04-roadmap](04-roadmap.md), [05-nfr-and-api-notes](05-nfr-and-api-notes.md), repo [AGENTS.md](../../AGENTS.md)

## 1. The idea in the user's words

> "Make a vscode extension that pool the new PR or comment from the bitbucket and show it on the sidebar. I can connect to the session that did the PR to fix the comment if needed. BA need to write all the idea and requirements into docs and developer need to report what it did."

("pool" is read as "poll".)

## 2. The idea in the BA's words

A VS Code extension that **polls Bitbucket on an interval** and shows **new pull requests and new review comments** in an **Activity Bar sidebar view**, so the developer sees review feedback without opening the browser.

The distinguishing feature: the developer often has **Claude Code create the PR**. When a reviewer later comments, the developer wants to **jump straight back into the same Claude Code session** that produced the PR, with the unresolved comments already handed to it, so the fix happens with full original context.

So the product has three pillars:

| Pillar | What it does |
|--------|--------------|
| 1. Poll | Periodically fetch PRs and comments relevant to me from Bitbucket Cloud. |
| 2. Show | Sidebar tree: PRs -> comment threads, unread/new markers, badge count, optional notification. |
| 3. Connect | Link a PR to the Claude Code session that created it, and open that session (user-triggered) in an integrated terminal, seeded with the unresolved comments. |

## 3. Problem and benefit

- Problem: review comments arrive in email/browser; context switching is slow; the Claude Code session that wrote the code is easy to lose, so fixes start from zero context.
- Benefit: one glance at the sidebar shows what is new; one click resumes the right session with the comments loaded.

## 4. Actors

- **Developer (primary)** - authors PRs (often via Claude Code), receives review comments.
- **Reviewer (secondary, Could)** - the user may also be a reviewer/assignee and wants to see new PRs/comments on PRs they review.
- **Bitbucket Cloud** - system of record (REST API 2.0).
- **Claude Code CLI** - external tool launched by the extension in a terminal.

## 5. Goals

| ID | Goal | Measure |
|----|------|---------|
| G1 | Know about new PRs/comments within one poll interval, without opening Bitbucket | New item appears in sidebar <= interval + request time |
| G2 | Never miss or double-count activity | Each comment is "new" exactly once; state survives VS Code restart |
| G3 | Resume the originating Claude Code session in <= 2 clicks from a PR/comment | Command available on PR node and comment node |
| G4 | Stay within Bitbucket rate limits and be quiet when idle | No more than the budget in [05](05-nfr-and-api-notes.md); backoff on 429 |
| G5 | Human in the loop | Nothing is posted, resolved, pushed or sent to Claude without a user click |

## 5a. Non-goals (this iteration)

See section 8 and [AGENTS.md](../../AGENTS.md) out-of-scope list.

## 6. Principles (inherited from AGENTS.md)

- Human in the loop: the extension only **reads** from Bitbucket in the MVP; launching Claude is always an explicit user action; the seeded prompt is shown/placed in the terminal for the user to send.
- Secure by default: credentials in `SecretStorage`; read-only scopes; no secrets/code in logs.
- Native feel: Activity Bar view container, TreeView, commands, status bar/notifications, integrated terminal.
- AI optional: the extension is fully useful without Claude Code installed (pillars 1 and 2).

## 7. Scope

### In scope for MVP
- Bitbucket Cloud only (ASSUMPTION, per AGENTS.md).
- Authentication with an Atlassian API token (read-only scopes) stored in `SecretStorage`.
- Polling of PRs and comments for configured repositories (see Q-03 in open questions).
- Sidebar tree, unread/new tracking, badge, optional notification, open in browser, mark as read, manual refresh.
- Link PR -> Claude Code session; "Open Claude session" command with comment seeding.

### Added 2026-11-30 (phase P1.2): auto-discovery
User request: "I need to query all of the PR relevant to me". The extension finds PRs I authored or review across all workspaces/repos my account can access, without a hand-written repo list (mode `explicit` | `auto` | `both`). See [02 epic E7](02-user-stories.md), [05 section 7](05-nfr-and-api-notes.md), [04 section 3a](04-roadmap.md).

### Added 2026-12-01 (phase P1.5): attach comments to Claude
User request (verbatim): "Add Attach comment button into the claude session (allow multiple attachments to fix all at 1 time)". On a PR the user marks any number of comment threads ("Attach to Claude"); one PR-level action opens the linked Claude Code session (terminal or editor tab) with only those comments in a single prompt so Claude fixes them all at once. Local-only, ids persisted, never auto-submitted, nothing pushed/resolved/posted by the extension. See [02 stories US-093..US-104](02-user-stories.md), [03 Q-87..Q-100](03-open-questions.md), [04 sections 3f-3g](04-roadmap.md).

### Later phases (documented, not built in MVP)
- Reply/resolve from the editor; Comments API inline threads; approve/request changes/merge/decline.
- Auto-fix comments with diff preview (AGENTS.md goal 3).
- AI-assisted PR review (AGENTS.md goal 4).
- Webhooks / push instead of polling (needs a public endpoint or relay - not feasible for a pure local extension; see 05).
- Bitbucket Server/Data Center, OAuth.

## 8. Out of scope (now)
- Creating PRs, pipelines/CI, Jira (AGENTS.md). UPDATE 2026-11-30: "multi-workspace dashboards beyond configured repos" is now IN scope in the narrow form of PR auto-discovery (epic E7, read-only, budget-governed) because the user asked for "all PRs relevant to me" (Q-37).
- Any automatic write to Bitbucket (post, resolve, approve, merge).
- Any automatic start of Claude Code or automatic sending of a prompt to it.
- Auto-fix and AI review (later phase).

## 9. How "connect to the session that did the PR" works (summary)

Detail and alternatives live in [03-open-questions](03-open-questions.md) (Q-06..Q-09) and stories US-020..US-024.

ASSUMPTION (default design): **layered link resolution**, first hit wins:

1. **Local mapping store** (extension `globalState`/workspace file) - `{workspace/repo/prId -> {sessionId, cwd, branch}}`; written by the manual "Link session" command or by auto-detection.
2. **Marker in PR description** - a machine-readable line such as `Claude-Session: <uuid>` added when Claude Code creates the PR (via a CLAUDE.md instruction / hook). The extension parses it from the PR `description` it already fetches. Survives machine changes if the same session store is present.
3. **Branch/cwd heuristic** - find Claude Code sessions whose recorded working directory/branch matches the PR source branch, offer a picker (read-only scan of Claude Code's local session store; the store format is not a public contract, so this is best-effort and flagged OPEN).
4. **Fallback** - `claude --continue` in the working directory that has the PR branch checked out (worktree or main checkout).

Launch action (user-triggered only): open an integrated terminal with `cwd` = the session's directory, running `claude --resume <session-id>` (verified flag in Claude Code CLI 2.1.318: `-r, --resume [value]`, `--session-id <uuid>`, `--fork-session`, `-c/--continue`). The unresolved comments are provided as an initial prompt (positional `[prompt]` argument) or copied to the clipboard / pre-typed, per setting; default is **place text in the terminal without pressing Enter** so the user reviews it first (ASSUMPTION; see Q-08).

## 10. Success criteria for the MVP
- Install, store token, configure one repo, see open PRs within 1 poll.
- Post a comment from another account in Bitbucket; within one interval a new-marker, badge increment and optional toast appear.
- Click "Open Claude session" on that PR; a terminal opens in the right directory resuming the linked session with the comment text ready.
- Restart VS Code: read/unread state is preserved; nothing is re-notified.
