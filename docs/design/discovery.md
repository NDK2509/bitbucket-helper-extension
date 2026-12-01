# Auto-discovery, ship gate A (steps 1-6 of 04-roadmap section 3a)

Scope: authored PRs across all my workspaces plus the mode switch. Reviewer discovery, repo enumeration, governor,
rescan sweep and leader lease (steps 7-13) are not built.

## Poll input = sources
`PollEngine.pollOnce` plans a list of `PrSourceSpec`s (`src/poll/sources.ts`):

| Source              | Request                                                      | Role               | Baseline scope (state key) |
| ------------------- | ------------------------------------------------------------ | ------------------ | -------------------------- |
| `repo`              | `GET /repositories/{ws}/{repo}/pullrequests?state=OPEN&pagelen=50` | classified client-side | `ws/repo` (unchanged)  |
| `workspaceAuthored` | `GET /workspaces/{ws}/pullrequests/{me}?state=OPEN&pagelen=50` | `author`          | `workspace:{slug}`         |

Order: explicit repos first (their user-typed spelling wins and keeps matching old state), then workspaces.
Each source yields candidates; `mergeCandidates` keeps one entry per PR (case-insensitive key `ws/repo#id`),
role precedence author > reviewer > needsLookup, union of scopes. Comments are then fetched once per merged PR
through the unchanged change-detection (`updated_on` / `comment_count`). `StateStore.recordPoll` receives the
successfully visited scopes and, per PR, the scopes that listed it: a PR is baselined (read) only if none of
its scopes was baselined before, so a new workspace is silent but a new PR in an already baselined repo is new.

## Modes (`bitbucketPr.discovery.mode`)
`explicit`: engine config has `discovery.enabled=false`, no workspace call. `auto`: `repositories` passed to the
engine is empty (setting untouched). `both` (default): both. The engine never sees the mode; `config/parse.ts`
holds the pure helpers (`explicitRepositories`, `discoveryEnabled`).

## Workspaces
`WorkspaceDirectory` (`src/discovery`, vscode-free) wraps `GET /user/workspaces`, caches
`{userUuid, fetchedAt, [{slug, uuid}]}` in `globalState` for `repoListTtlHours`, ignores another account's cache,
reports 403 as `forbidden` (never cached). Include/exclude filter is applied after the cache so changing it costs
nothing. 403 -> engine sets `discoveryBlocked` (one probe per session / per settings change / rescan), explicit repos
keep working, status `unavailable: missingScope`.

## Q-38 reviewer role
Swagger: `reviewers` is only on the PR's self URL. `classifyFromList` trusts a non-empty list only; empty/missing ->
`needsLookup` -> `GET .../pullrequests/{id}` (cached per `updated_on`, max 25 per poll, over the cap a stale answer
is kept and unknown PRs are counted in `unresolvedReviewerChecks`, shown as a tree node). No lookups when the
reviewer role is not included. Explicit mode is therefore identical to the MVP except for these lookups.

## Errors
404/403 on any source: recorded on the source, last known PRs kept, others continue. `badResponse` is also tolerated
for workspace sources only (unverified endpoint). Everything else is fatal and goes to the scheduler as before.

## Notices (VS Code side, `src/discoveryNotices.ts`)
Scope notice (once per session/rescan): Open token help / Use explicit only. First-run notice (once, again if the
workspace count moves by more than 50%): Choose workspaces / Use explicit only. Neither changes anything without a click.

## Risks
Unverified live: S7 (list payload), S9, S10, S11 (see spikes.md). Atomic recording: a fatal error mid-poll discards
the poll's comment fetches (they are repeated next poll); acceptable at W + R requests per tick.
