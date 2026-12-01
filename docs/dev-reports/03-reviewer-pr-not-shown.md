# 03 - Reviewer PRs not shown ("I can not scan even I have 2 PRs in reviewing")

Date: 2026-11-30. Author: `senior-dev`. Bug report from a real run in the Antigravity IDE. Repo `xtremedesign/customer-app`
(3 open PRs, user is reviewer on #253 and #260), discovery mode `both`, roles author + reviewer.
No token was read and no network call was made (by me or by any test).

## Root cause analysis

### Proven from code and artefacts

1. **The log line comes from the old MVP build, not from the current source.** The user's line
   `Poll finished: 1 repo(s), ~2 request(s), 0 new PR(s), 0 new comment(s)` has no `source(s)` / `PR(s)` /
   `reviewer check(s) pending` fields. I extracted the bundled `dist/extension.js` from
   `/home/kynguyen/Projects/bitbucket-ext/bitbucket-pr-assistant-0.1.0.vsix` (built 16:53): it logs exactly
   `Poll finished: ${repositories.length} repo(s), ~${n} request(s), ... new comment(s), ... ms`. The newer
   `out/bitbucket-pr-assistant-0.1.0.vsix` (17:43) and the current source log `N source(s), N PR(s) ...`.
   So the installed extension was the MVP build (same version string `0.1.0`, so it is easy to mistake one for the other).
2. **The MVP could never show reviewer PRs on this payload.** Its `classify` was
   `author.uuid === me.uuid ? 'author' : (pr.reviewers.some(uuid === me.uuid) ? 'reviewer')`, and its mapper turned a
   missing `reviewers` field into `[]`. Bitbucket's swagger says list responses omit `reviewers` (this is Q-38 from report 02,
   which the current source already addresses with a per-PR lookup). The MVP therefore dropped every PR the user only reviews.
3. **`~2 requests` in the MVP means the list call succeeded.** In the old `pollOnce`, `requests` starts at 1 and a repo adds
   `requestCount` (1 for the list + 1 per comment fetch) only when `pollRepo` returns; on a 404/403 the `catch` skips the
   addition and logs `Repository ... failed: notFound` at WARN, giving `~1`. `~2` = `GET .../pullrequests` answered 200 and no PR
   was classified as mine (0 comment fetches). A wrong workspace slug (404) would have produced `~1` plus a WARN line, so the slug
   `xtremedesign` is very probably correct and the token can read the PR list. (Residual: a 200 with an empty list is also `~2`;
   the user says 3 PRs exist.)

   Note the hypothesis in the task ("404/403 source error") is therefore not what the log shows. The user's log excerpt only showed
   the Poll finished lines; a WARN `Repository ... failed` line should be absent. Worth checking.

### Paths that yield "nothing shown" in the CURRENT source (read from code) and what the user sees

| Path | Sidebar before this change | Now |
|---|---|---|
| signed out / no sources | welcome view | unchanged |
| repo list 404 / 403 (tolerated, `toSourceError`) | warning node `ws/repo: not found`, click opens settings | `ws/repo: not found (HTTP 404)`, hint text (slug in the URL / needed scopes), click runs Diagnose; WARN log with kind, HTTP status and the client's safe message |
| other list errors (401, 429, 5xx, network, `badResponse` on a repo) | problem node; polling backs off | unchanged |
| repo listed OK, but no PR is mine and the list has no `reviewers` | lookups per PR (fine) | unchanged logic; now logged per source |
| every lookup fails (404/403/missing `reviewers`) | **cached as "not a reviewer" until the PR's `updated_on` changed** -> PRs hidden silently | **bug fixed**: not cached, retried after 5 min, counted as pending, WARN per PR, tree says "N not yet checked" |
| over the 25-lookup cap | tree note "N not yet checked" | unchanged |
| uuid spelled differently (braces / case) between `GET /user` and reviewer entries | **never matched, silently hidden** | **bug fixed** (normalised compare, account_id fallback) |
| listed OK, zero PRs shown, no errors | tree showed only "Last updated HH:MM" (the `viewsWelcome` "No open pull requests" text never renders, because the tree is not empty while that status node exists) | new node `N open pull request(s) found, none where you are author or reviewer` (or "No open pull requests found in the queried sources"), click runs Diagnose |
| `includeRoles` excludes the role | silently filtered | counted as `filteredOut` in the log; Diagnose marks `[hidden: role excluded ...]` |
| discovery 403 | warning node | unchanged |

### Hypotheses that need the user's check

- Which build is actually installed in Antigravity. Check the log for `source(s)` in the `Poll finished` line. If it still says `repo(s)`, the old
  bundle is running: rebuild (`scripts/build-vsix.sh --install-antigravity`, which is the user's step; note the existing `out/` vsix
  predates this fix) and run `Developer: Reload Window`.
- If the new build is running and #253/#260 still do not show: run **Bitbucket PR: Diagnose** and read the per-PR role lines. Possible findings:
  `not mine (PR lookup: N reviewer(s): <names>; none is me)` means the account the token belongs to is not the reviewer shown in the UI
  (for example a different Atlassian account or an alias); `unknown, PR lookup FAILED ...` shows the status of the lookup.
- That the live list payload really omits `reviewers` (S7) is still unverified; the code handles both cases.

## Changes

Files changed (all under `/home/kynguyen/Projects/bitbucket-ext/`):

- `src/api/identity.ts` (new): `normalizeUuid`, `isSameUser` (normalised uuid, else equal non-empty `accountId`).
- `src/api/types.ts`, `src/api/mappers.ts`: `BitbucketUser.accountId`; `mapUser` keeps `account_id`; `RepositoryInfo` + `mapRepository`.
- `src/api/client.ts`: `getRepository` (`GET /repositories/{ws}/{repo}`).
- `src/poll/sources.ts`: `classifyFromList` uses `isSameUser` for author and reviewers.
- `src/state/types.ts`, `src/state/stateStore.ts`: identity `accountId`; own-comment and account-switch checks use `isSameUser`.
- `src/poll/pollEngine.ts`: `SourceReport` / `SourceError` (with HTTP status) / `getSourceReports()`; per-source INFO line
  (`listed, author, reviewer, needsLookup, filteredOut, lookups, lookupFailures`), WARN line for a failed source with kind, status and safe message,
  `Reviewer lookups: made/cached/reviewer/notReviewer/failed/deferred` line, `source error(s)` in the poll summary; reviewer cache is now
  `known | failed(retryAt)`; lookups that return nothing usable are retried after `REVIEWER_LOOKUP_RETRY_MS` (5 min) and counted as pending.
- `src/views/treeModel.ts`: error nodes show HTTP status and a hint, click runs `bitbucket-pr.diagnose`; new `status:empty` node; `sourceReports` input.
- `src/controller.ts`: passes `sourceReports`.
- `src/diagnose/diagnose.ts` (new, vscode-free): `runDiagnostics(client, input)` returns report lines; `closeSlugs`.
- `src/commands/diagnose.ts` (new), `src/commands/index.ts`, `package.json`, `eslint.config.mjs`: command `bitbucket-pr.diagnose`
  ("Bitbucket PR: Diagnose", palette when signed in, view overflow menu); `src/diagnose/**` added to the vscode-free lint list.
- `README.md`: section "When no pull request shows up".
- Tests: new `test/unit/api/identity.test.ts`, `test/unit/diagnose/diagnose.test.ts`; extended `pollEngine`, `sources`, `treeModel`, `stateStore`,
  `client`, `mappers` tests. One existing assertion updated deliberately (tree error node command is now `bitbucket-pr.diagnose`), and the old
  "404 lookup counts as not mine" test was replaced because that behaviour was the bug.

Diagnose output (read-only, no titles/comments/code/secrets; display names only): settings echo, signed-in display name and uuid/account-id shape,
`GET /user/workspaces` slugs (or 403 scope hint), per repo `GET repository` and `GET pullrequests?state=OPEN` outcome with HTTP status, PR count,
one role line per PR (author / reviewer via list / reviewer via lookup / not mine with the reviewer display names seen / unknown with lookup status),
a 404 section (slug vs display-name explanation, "workspace visible -> repo slug wrong" or "not visible -> did you mean ..."), and a
"none of the N PRs is yours: check the account" line.

## Commands run and results

| Command | Result |
|---|---|
| `npm test` (baseline) | 19 files, 219 tests pass |
| `npm run typecheck` | exit 0 |
| `npm run lint` | exit 0 |
| `npm run format:check` | all files match Prettier |
| `npm run compile` | exit 0, `dist/extension.js` 115.1 kB (dev build) |
| `npm test` | 21 files, 243 tests pass |
| `npx vsce package --allow-missing-repository --skip-license --out out/test.vsix` | packaged (6 files, 32 kB); `out/test.vsix` deleted afterwards |

Test failures hit and fixed while writing: my own diagnose fixture used a different uuid than the fake signed-in user (test bug, no product bug);
two existing tests needed intentional updates (listed above). Not run: `scripts/build-vsix.sh` (per instruction). The existing
`/home/kynguyen/Projects/bitbucket-ext/out/bitbucket-pr-assistant-0.1.0.vsix` and the root-level vsix are stale (do not contain this fix).

## Unverified / known limits

- Nothing ran in VS Code or Antigravity: the command, tree nodes and progress notification are verified by type-check, lint, the manifest consistency test and the
  vscode-free unit tests only. The live payload shape (does the list omit `reviewers`? does `GET /user` return braced uuids?) is unverified.
- A persisted identity from before this change has no `accountId`; the account-id fallback activates after the next sign-in. The uuid match (now normalised) does not depend on it.
- The reviewer lookup treats a detail payload without a `reviewers` field as "no answer" (retried every 5 min per PR, bounded by the 25/poll cap).
  If Bitbucket omitted `reviewers` for PRs with none, such PRs would be re-fetched every 5 minutes; Diagnose would show it.
- Diagnose uses the same classification code as the poll but does not run the poll; it does not check comments.
- The `viewsWelcome` entry "No open pull requests..." remains but is effectively unreachable while status nodes exist (kept, not removed).

## What the user must check

1. In the Bitbucket PR output channel: does the `Poll finished` line contain `source(s)`? If it says `repo(s)`, the old build is still loaded;
   rebuild and install (`scripts/build-vsix.sh --install-antigravity`), then reload the window.
2. With the new build, run **Bitbucket PR: Diagnose** and send back the output (it contains no secrets). Expected for a correct setup:
   `GET repository: ok`, `GET pullrequests: ok, 3 open PR(s)`, `#253` and `#260` as `role=reviewer (found by PR lookup ...)`.
3. If Diagnose says 404, copy the two segments from the browser URL `bitbucket.org/<workspace>/<repo>` into `bitbucketPr.repositories`
   (the display name "XTREME-D Inc." is not the slug).
4. If a PR shows `not mine ... none is me`, confirm the token belongs to the same Atlassian account that appears as reviewer in the UI.
