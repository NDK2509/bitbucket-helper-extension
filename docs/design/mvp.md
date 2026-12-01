# MVP design (steps 0-17 of 04-roadmap)

## Goals and constraints
Poll Bitbucket Cloud, show PRs and comments in a sidebar with unread tracking, and relaunch the linked Claude Code
session with unresolved comments. Read-only toward Bitbucket. No runtime dependencies; bundled with esbuild.

## Module map
| Dir | VS Code free | Responsibility |
|-----|-------------|----------------|
| `src/api` | yes (lint-enforced) | `BitbucketClient` (GET only, pagination via `next`, timeout, host allowlist, error mapping, rate-limit headers), mappers from raw JSON, `HttpTransport` seam for mocking, auth header builder |
| `src/state` | yes | `StateStore`: versioned persisted read/unread state over a `KeyValueStore` (`Memento`-compatible); baseline, dedupe by comment id, prune |
| `src/poll` | yes | `PollEngine` (one poll cycle -> snapshots + new activity), `PollScheduler` (timer, no overlap, backoff, near-limit, debounce), `threads`, `summary` (toast text) |
| `src/session` | yes | marker parsing, link store and resolution, cwd choice, prompt builder, launch plan |
| `src/views/treeModel.ts` | yes | pure tree construction (testable); `prTreeProvider.ts` maps it to `TreeItem`s |
| `src/config`, `src/git` | `parse.ts` / `remoteParser.ts` yes | settings parsing and `git remote` URL parsing; thin vscode wrappers beside them |
| `src/auth`, `src/terminal`, `src/commands`, `src/controller.ts`, `src/extension.ts` | no | VS Code glue: SecretStorage, terminals, commands, orchestration, wiring |

`eslint.config.mjs` forbids importing `vscode` from the VS Code free files.

## Key decisions
- **Change detection**: list all OPEN PRs per repo each poll; refetch comments only when `updated_on` or `comment_count` changed or the PR has no in-memory comments (first poll after start). Independent of spike S1.
- **First poll**: per-repository baseline marks everything read. A PR first seen later is "new" but its pre-existing comments are baselined read (adding yourself as reviewer of an old PR must not flood the view). Own comments are never new. Dedupe by comment id (so no clock-skew overlap is needed, NFR-R3).
- **Persistence**: only ids/flags/timestamps (and identity uuid/display name) go to `globalState`; comment text and titles are in memory only. Links live under a separate key. Corrupt/unknown version -> reset with a log line.
- **Errors**: fatal (auth, 429, network, timeout, 5xx) abort the poll and go to the scheduler: auth stops polling until sign-in; others back off x2 per failure (cap 15 min, Retry-After honoured, near-limit doubles the interval). 404/403 on one repo become a node on that repo while others continue.
- **Launching Claude**: `createTerminal({shellPath, shellArgs, cwd})`, never `sendText` of a command line. Executable looked up on PATH first so a missing binary gives a clear message. Seed text: sanitized, bracketed-paste, `sendText(text, false)` after `seedDelayMs`. `argument` mode passes it as an argv element. No bypass flags exist anywhere in the code.
- **Description-derived cwd** is only honoured inside a workspace folder; manual-link cwd is trusted (user chose it).
- **Workspace Trust**: `untrustedWorkspaces: limited`; `bitbucketPr.repositories` restricted, `claude.command` machine-scoped; no git or terminals when untrusted.
- **Activation**: `onStartupFinished`, first poll 2 s later (no network on the activation path).
- **Notifications and hideResolved** (Should stories US-015, US-017) were included because the settings contract (US-032) names them and they are small.

## Risks carried
S1/S3/S4 unverified against live systems (see `spikes.md`); no extension-host test was run (see dev report).
