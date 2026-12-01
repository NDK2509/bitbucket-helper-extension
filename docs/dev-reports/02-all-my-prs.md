# 02 - Query all PRs relevant to me: ship gate A (authored discovery)

Date: 2026-11-30. Author: `senior-dev`. User request: "I need to query all of the PR relevant to me".
Scope: 04-roadmap section 3a steps 1-6 (ship gate A) plus the Q-38 check. Stories: US-047, US-048, US-049,
US-053, US-054, US-055 (scope part), US-062 (adapted), and a small pulled-forward slice of US-057
(include/exclude workspaces, no quick pick). Design: `docs/design/discovery.md`. Spikes: `docs/design/spikes.md`.

## Honest status

- Typecheck, lint, bundle, 219 unit tests and the Prettier check all pass (commands below).
- **Nothing was run against a live Bitbucket account and the extension was never loaded in VS Code** (same
  limitation as report 01). Everything that touches the `vscode` API (the two notifications, the rescan command,
  context keys, tree rendering of the new nodes) is verified only by type-checking and the manifest test. The
  discovery logic itself (sources, merge, baseline, workspace cache, degradation, reviewer lookup) is unit-tested
  against a mocked API.
- **Roadmap step 6 ("acceptance on a real account") is NOT done.** It needs credentials. Ship gate A is therefore
  "code complete, unit-tested, not live-verified".
- Spikes S7-S12 are all unverified live. S7, S9, S10, S11 got static evidence only (details below).
- Reviewer discovery (US-050 and steps 7-13: repo enumeration, governor, sweep, rescan sweep, leader lease) is not built.

## What changed

New (all vscode-free except `discoveryNotices.ts`):
- `src/poll/sources.ts`: `PrSourceSpec` (explicit repo, workspace-authored), `classifyFromList`, `mergeCandidates` (dedupe, role precedence, scope union).
- `src/discovery/workspaceDirectory.ts`: `GET /user/workspaces` with a `globalState` cache (slugs + uuids only, TTL, per-account, 403 -> `forbidden`).
- `src/discovery/workspaceFilter.ts`: include/exclude by slug; `src/discovery/firstRunNotice.ts`: show-once rule.
- `src/discoveryNotices.ts` (VS Code): scope-degradation notice and first-run notice; neither acts without a click.
- Tests: `test/unit/poll/sources.test.ts`, `test/unit/discovery/workspaceDirectory.test.ts`.
- Docs: `docs/design/discovery.md`, S7-S12 section in `docs/design/spikes.md`, this report.

Changed:
- `src/api/client.ts`: `listWorkspaces`, `listAuthoredPullRequests`, `getPullRequest`. `src/api/mappers.ts`/`types.ts`: `reviewers` is now optional (missing != empty), `destinationRepo` from `destination.repository.full_name`, `WorkspaceRef`, `mapWorkspaceAccess`.
- `src/poll/pollEngine.ts`: rewritten around sources (plan -> fetch each -> merge -> resolve roles -> comments -> one `recordPoll`). New `PollConfig.discovery`, `getDiscoveryStatus()`, `unresolvedReviewerChecks`, `resetDiscovery()`; constructor takes a `WorkspaceDirectory`; `clearSnapshots()` is now async. `Role` is re-exported from `sources.ts`.
- `src/state/stateStore.ts`/`types.ts`: `recordPoll(visitedScopes, observed, now)`; a PR is baselined only if none of its scopes was baselined; scope keys `ws/repo` (unchanged) and `workspace:{slug}`. State version unchanged (additive keys).
- `src/config/parse.ts`, `settings.ts`: `parseDiscoveryMode`, `parseWorkspaceSlugs`, `explicitRepositories`, `discoveryEnabled`; budget warning ignores the explicit list in mode `auto`.
- `src/controller.ts`: builds the engine config from the mode, `bitbucketPr.hasSources` context key (replaces `hasRepositories`), `rescanDiscovery()`, discovery reset on sign-in / settings change, notices after each poll.
- `src/views/treeModel.ts`: status nodes for missing scope, no workspaces, all excluded, per-workspace errors, discovery summary, unchecked reviewer count; `hasRepositories` input renamed `hasSources`.
- `src/commands/index.ts` (new command `bitbucket-pr.discovery.rescan`, "Rescan My Workspaces"), `commands/auth.ts` (sign-in prompt names `read:workspace:bitbucket`), `commands/repos.ts` (no remote suggestion in mode `auto`).
- `package.json`: settings `bitbucketPr.discovery.mode` (`explicit|auto|both`, default `both`), `.includeWorkspaces`, `.excludeWorkspaces`, `.repoListTtlHours` (24); `restrictedConfigurations` extended; welcome texts and `when` clauses use `hasSources`; command in palette and view overflow menu.
- `eslint.config.mjs`: `src/discovery/**` added to the vscode-free list. `README.md`: scope table, "Finding all my pull requests", settings, privacy, limitations.
- Existing tests adapted (not weakened): `pollEngine.test.ts` (fake source/config/directory), `treeModel.test.ts` (`hasSources`), plus new cases in client, mappers, parse, stateStore, treeModel and manifest tests.

## Roadmap steps

| Step | Status | Notes |
|------|--------|-------|
| 0 spikes S7-S10 | static only | see below; Q-38 fixed defensively |
| 1 sources refactor, dedupe, precedence (US-053) | done | the 146 existing tests pass; 73 new tests |
| 2 US-047 settings and mode switch | done | explicit = MVP, except the Q-38 lookups (see deviations) |
| 3 US-048 workspace list + cache, US-055 403 degradation | done | mocked 200/401/403/empty/TTL/other-account tests |
| 4 US-049 authored per workspace, US-054 baseline | done | per-workspace scope baseline, new-workspace silent |
| 5 US-062 first-run notice, README/sign-in scopes | done (UI unverified) | adapted, see deviations |
| 6 acceptance on a real account | NOT DONE | no credentials |

## Q-38: how "Reviewing" was derived, and the fix

The shipped `classify` returned `reviewer` only if `pr.reviewers` contained my uuid, and the mapper turned a missing
`reviewers` field into `[]`. The official swagger says `reviewers` "is only included on a pull request's self URL" and
`participants` only "when an API requests a pull request by id". If the live list behaves like that (UNVERIFIED), the
MVP "Reviewing" group was always silently empty.

Fix (`classifyFromList` + `PollEngine.resolveRoles`): the mapper keeps missing distinct from empty; a list `reviewers`
array is trusted only when non-empty; otherwise a per-PR `GET .../pullrequests/{id}` decides. Lookups are cached per
`updated_on`, capped at 25 per poll (over the cap a stale answer is kept; never-checked PRs are counted), skipped
entirely when `reviewer` is not in `includeRoles`, and a 404/403 on a lookup counts as "not mine" instead of failing
the poll. The tree shows "N pull request(s) not yet checked for your reviewer role" so the gap is never silent.
I did not use `fields=+values.reviewers`: it is unverified and a 400 would break every poll.

Cost: one extra request per open PR by someone else (with an empty/missing list) after each restart and whenever that
PR's `updated_on` changes. If a user watches a repo with many such PRs this adds up to the cap per poll, then settles.

## Decisions and deviations

1. **Explicit mode is not byte-for-byte the MVP**: it makes the Q-38 lookups described above. Otherwise the same requests, in the same order (the existing assertions pass unchanged).
2. **Baseline scope per source** (`workspace:{slug}`) with "baselined if none of its scopes was baselined before". Chosen so a new workspace is silent while a new PR in an already-baselined explicit repo is still new even if the workspace is not yet baselined.
3. **Atomic recording**: state is written once per poll after all sources and comments; a fatal error mid-poll discards that poll's comment fetches (repeated next poll). The MVP committed per repo but discarded the activity of earlier repos on a fatal error anyway.
4. **`badResponse` tolerated for workspace sources** (shown as "unexpected response" on that workspace): the endpoint and its parameters are unverified, and a bad discovery answer must not stop explicit repos. Not tolerated for explicit repos (unchanged).
5. **`mode` is also in `restrictedConfigurations`** (the BA only required include/exclude, NFR-D5): a workspace file should not be able to switch an untrusted window into discovery.
6. **First-run notice (US-062) adapted**: there is no sweep, so no "Start" action and no repo count/time estimate; it states that authored PRs are listed and reviewer PRs still need listed repos, with "Choose workspaces" (opens settings; the quick pick `chooseWorkspaces` is US-057 and not built) and "Use explicit only". The 50% re-show rule uses workspace count.
7. **Pulled forward from US-057**: `includeWorkspaces` / `excludeWorkspaces` (cheap, applied after the cache). Not built: `excludeRepositories`, `chooseWorkspaces`, `maxRepositories`, sweep/budget settings (nothing to configure yet).
8. **`discovery.rescan` command** is minimal (drop the workspace cache, clear the scope-degraded flag, poll). The full US-056 behaviour (sweep, node action counts, req/h) is not built.
9. `listWorkspaces` sends no `pagelen` (max unverified) and follows `next`; `listAuthoredPullRequests` sends `pagelen=50` and a percent-encoded uuid (unverified, S11).
10. Budget warning is still `repos x 3600/interval > 600`; it ignores the W requests per tick of discovery (the BA formula `P x (W+H) + Cm + 40` is step 8). W is typically 1-5, so the error is small.
11. US-055 items not done: the "unsupported authentication mechanism for the workspace endpoint" message (a 401 there is indistinguishable from bad credentials without live data) and the extra `read:repository:bitbucket` degradation (no repo enumeration yet).
12. US-048 AC "status node: no workspaces found" and "excluded" are implemented as tree nodes; the `status:discovery` summary node states the authored-only limit (transparency).

## Commands run and real results

| Command | Result |
|---------|--------|
| `npm test` (baseline before changes) | 17 files, 146 tests pass |
| `curl https://api.bitbucket.org/swagger.json` (static spec, no credentials) + python parse | swagger facts in `docs/design/spikes.md` |
| WebFetch `support.atlassian.com/.../api-request-limits/` | per-user rolling hour; `/user` and `/workspaces` buckets not documented |
| `npm run typecheck` | exit 0 |
| `npm run lint` | exit 0 (two findings fixed along the way: `prefer-const`, unused destructured variable in a test) |
| `npm run compile` | exit 0; `dist/extension.js` 100.9 kB (dev build, was 79.7 kB) |
| `npm test` | 19 files, 219 tests, all pass (about 0.5 s) |
| `npm run format:check` | all files match Prettier |

Test failures hit and fixed while writing tests: two of my own new tests had wrong fixtures (a stale `StateStore`
instance created before the poll; a workspace cache shared across engines). No product bug was found by them.
No real network call is made by any test (mock transport / fake lister). I did not run `npm run package` (it would
overwrite the existing `.vsix`).

## Known issues and limitations

- Live behaviour unverified: list payload omitting `reviewers` (S7), authored endpoint parameters and uuid encoding (S11), `/user/workspaces` page size and membership scope (S9), rate bucket (S10), `q` syntax (S8).
- UI paths never executed: notifications, rescan command, tree nodes, `hasSources` welcome states, settings change handling.
- Reviewer PRs outside listed repositories are still not found (US-050 not built); README and the first-run notice say so.
- Every open window runs discovery independently (US-063 not built).
- Reviewer lookups are in memory only: after a restart up to 25 per poll are repeated.
- A workspace PR list longer than 10 pages (500 PRs) is truncated with a log line only (no tree node, unlike comments).
- Switching `both -> explicit -> both` keeps the old workspace baseline, so PRs created in between show as new once.
- A PR whose repo is reached under a different spelling than the stored state key (mixed-case explicit entry) keeps the explicit spelling; a PR seen only through discovery uses the API's lowercase `full_name`.

## Gaps to route to `ba`

1. Q-38 outcome: the shipped Reviewing group is probably empty on the live API (static evidence). Decide whether the per-PR lookup cost (cap 25/poll, per-restart repeat) is acceptable for explicit repos, or whether to wait for S7/S8 and prefer a server-side `q` filter.
2. US-049 says "no per-PR calls when nothing changed". True for authored PRs; false for explicit-repo PRs by others with a missing/empty list `reviewers` (the lookup). Confirm.
3. US-062 needs a rewrite for gate A (no sweep): confirm the adapted wording and the workspace-count re-show rule, and whether `chooseWorkspaces` should be pulled forward.
4. US-055: provide the exact behaviour for a 401/403 from the workspace PR endpoint when the token type is unsupported (spec lists `api-token`; swagger shows basic/oauth2/api_key), and whether "Use explicit only" should write at user scope only (implemented) even if the setting was set in workspace settings.
5. US-047 "explicit reproduces MVP byte-for-byte" conflicts with the Q-38 fix; relax to "no discovery requests".
6. Someone with a real account must run S7-S11 and roadmap step 6 (acceptance), ideally with 2 workspaces, one authored PR in each, a PR where the tester is a reviewer, and an account whose token lacks `read:workspace:bitbucket`.

## Next steps

1. Live acceptance for gate A (checklist in gap 6); fix what breaks; update `spikes.md` with VERIFIED results.
2. S7/S8 live, then decide the reviewer strategy (server-side filter vs lookups) and build steps 7-13.
3. Press F5 and exercise the new UI paths (first-run notice, scope notice, rescan, settings changes).
