# Bitbucket PR Assistant — VS Code Extension

## Idea
A VS Code extension that helps a developer **manage Bitbucket pull requests and their comments without leaving the editor**, **auto-fix review comments** on their own PRs, and **review other people's PRs when needed** (optionally AI-assisted).

## Goals
1. **Manage PRs** — see PRs I authored / am assigned to / am reviewing; open details, diffs, changed files; check out the PR branch; approve / request changes / merge / decline.
2. **Manage comments** — view general and inline comment threads in the editor (VS Code Comments API); reply, resolve/unresolve, track open tasks; filter to "unresolved only".
3. **Auto-fix comments** — for a review comment on my PR, gather context (file, line range, thread, surrounding code), propose a code change, show a diff preview, and apply it only after I approve. Optionally reply to / resolve the thread afterwards (with confirmation).
4. **Review PR when needed** — on demand, review a PR's diff (AI-assisted, optional), produce suggested comments, and let me edit/select which ones to post.

## Principles
- **Human in the loop**: nothing is posted, resolved, approved, pushed, or applied to files without explicit confirmation. Auto-fix changes are previewed and undoable.
- **AI is optional and pluggable**: the extension works fully without AI. Provider/model configurable by the user; it must be transparent what data leaves the machine.
- **Secure by default**: credentials live in VS Code `SecretStorage`; minimal API scopes; no secrets or code in logs.
- **Native feel**: use VS Code views, commands, Comments API, diff editor, status bar and progress UI.

## Scope (initial assumptions — to be confirmed by the BA)
- Target: **Bitbucket Cloud** (REST API 2.0) first; Server/Data Center later if needed.
- Auth: API token / app password first; OAuth later.
- Language: TypeScript, VS Code extension API, bundled with esbuild.

## Out of scope (for now)
- Creating PRs, pipelines/CI management, Jira integration, dashboards beyond PRs relevant to me (authored / reviewing) across my Bitbucket workspaces.

## Agents

Project subagents live in `.claude/agents/`:

| Agent | File | Role |
|-------|------|------|
| `ba` | [.claude/agents/ba.md](.claude/agents/ba.md) | Business Analyst. Analyzes and refines requirements, writes user stories + acceptance criteria, lists open questions, defines MVP/roadmap. Writes to `docs/requirements/`. Does not touch source code. |
| `senior-dev` | [.claude/agents/senior-dev.md](.claude/agents/senior-dev.md) | Senior TypeScript/VS Code extension developer. Designs and implements features, writes tests, runs lint/build/test. Reads requirements from `docs/requirements/`. |

### Workflow
1. **Requirements first** — ask `ba` to analyze an idea or feature → output in `docs/requirements/`.
2. **Resolve open questions** — answer the `OPEN:` items (or accept the `ASSUMPTION:` defaults).
3. **Build** — ask `senior-dev` to implement a specific story, one at a time, starting with the MVP.
4. **Feedback loop** — `senior-dev` routes requirement gaps back to `ba`.

Example prompts:
- "Use the `ba` agent to analyze the auto-fix comment feature and write user stories."
- "Use the `senior-dev` agent to implement story US-001: sign in and list my open PRs."

## Repository layout (planned)
```
AGENTS.md
.claude/agents/        # ba.md, senior-dev.md
docs/requirements/     # BA output
docs/design/           # dev design notes
docs/dev-reports/      # senior-dev reports of what was done (one per task)
src/                   # extension source (see senior-dev.md for architecture)
```

## Conventions
- Command IDs prefixed `bitbucket-pr.*`; settings prefixed `bitbucketPr.*`.
- Conventional Commits for commit messages.
- Do not commit, push, or publish unless explicitly asked.
