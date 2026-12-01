# 01 - MVP build report

Date: 2026-11-30. Author: `senior-dev`. Scope: roadmap steps 0-17 (04-roadmap section 2) in one pass.
Stories: US-001, 002, 003, 005, 006, 007, 008, 010, 011, 012, 013, 014, 020, 021, 022, 023, 030, 031, 032 (Must)
plus US-015, US-017 and part of US-033 (Should, small). Not built: US-009, 016, 024 (beyond the `--continue`
confirmation), 004, 018, 025, 026. Design: `docs/design/mvp.md`. Spikes: `docs/design/spikes.md`.

## Honest status

- Lint, type-check, bundle, 146 unit tests and `vsce package` pass (commands and output below).
- **The extension was never run inside VS Code.** No Extension Development Host session, no real Bitbucket
  call and no interactive Claude Code session was possible in this environment. An attempt to run an
  `@vscode/test-electron` smoke test (which downloads and launches a VS Code binary) was blocked by the
  permission system, so I removed that dependency and harness rather than work around it. Everything that
  touches the `vscode` API (tree rendering, commands, terminal launch, SecretStorage, context keys) is
  verified only by type-checking and by a manifest-consistency unit test. Expect to find runtime issues on first F5.
- Live-API assumptions (S1, S3, parts of S2) and the TUI paste behaviour (S4) are UNVERIFIED; safe defaults are in place.

## Files created

Root: `package.json`, `package-lock.json`, `tsconfig.json`, `esbuild.mjs`, `vitest.config.mts`, `eslint.config.mjs`,
`.prettierrc`, `.prettierignore`, `.gitignore`, `.vscodeignore`, `README.md`, `media/bitbucket-pr.svg`,
`.vscode/{launch,tasks,settings,extensions}.json`.

`src/` (40 files, about 3,400 lines; `src/api`, `state`, `poll`, `session` and the `treeModel`/`parse`/`remoteParser`
files have no `vscode` import, enforced by an ESLint `no-restricted-imports` rule):
- `api/`: `client.ts` (GET-only, pagination, timeout, allowlist, error mapping, rate-limit headers), `mappers.ts`, `errors.ts`, `auth.ts`, `http.ts`, `types.ts`
- `state/`: `stateStore.ts`, `types.ts`
- `poll/`: `pollEngine.ts`, `scheduler.ts`, `threads.ts`, `summary.ts`
- `session/`: `marker.ts`, `link.ts`, `cwd.ts`, `prompt.ts`, `launchPlan.ts`
- `views/`: `treeModel.ts` (pure), `prTreeProvider.ts`
- `config/`: `parse.ts` (pure), `settings.ts`; `git/`: `remoteParser.ts` (pure), `suggestRepos.ts`
- `auth/credentialStore.ts`, `terminal/{executable,claudeTerminals}.ts`, `commands/{index,auth,repos,prActions,session,target}.ts`
- `controller.ts`, `extension.ts`, `util/{logger,redact,text,url,outputChannelLogger}.ts`

`test/unit/` (17 files, 146 tests): api client + mappers, state store, poll engine, scheduler (fake timers),
threads, summary, marker/link/cwd, prompt (golden + hostile text), launch plan, settings parsing, git remote
parsing, tree model, executable lookup, util, and `manifest.test.ts` (commands declared = registered, menus and
welcome reference declared commands, every setting read is declared, every `when` context key is set).

Docs: `docs/design/mvp.md`, `docs/design/spikes.md`, this report.

## Roadmap step coverage

| Step | Status | Notes |
|------|--------|-------|
| 0 scaffold | done (not run in host) | view container, view, 13 commands, `bitbucketPr.*` settings, welcome states, F5 config |
| 1 US-001 credentials | done | SecretStorage only (`bitbucketPr.credentials`), masked token input, sign-out keeps unread state |
| 2 US-002 validate | done with deviation | `GET /user` runs BEFORE saving; bad creds are not stored (AC says save then validate). 401 / 403 / network messages are distinct |
| 3 US-032 + 003 | done | settings contract plus `seedDelayMs`; repo suggestion from `git config --get-regexp remote.*.url` (execFile, trusted workspaces only) with confirm and "don't ask again"; per-repo error node on 404/403 |
| 4 API client | done | see decisions |
| 5 US-030 state | done | versioned, prune at 14 days and 5,000 comments, reset on corrupt |
| 6 US-006 diffing | done with deviation | see decisions (no early stop on `updated_on`) |
| 7 US-005/007/008 scheduler | done | clamp 30 s, no overlap, 5 s refresh debounce, backoff, Retry-After, near-limit x2, auth pauses; budget warning when `R x 3600/interval > 600` |
| 8-9 US-010/011 tree | done | groups, PR and thread nodes, resolved hidden (US-017 included), deleted/pending dropped, "More comments on Bitbucket" node when the 500-comment cap hits |
| 10 US-012/013 unread, badge | done | text marker `● N new`, view badge, mark read per node / PR / all |
| 11 US-014 open in Bitbucket | done | only `https://bitbucket.org` URLs are opened; falls back to a constructed PR URL |
| 12 US-031 errors/log | done | status nodes for auth/rate-limit/offline/repo errors; `Bitbucket PR` output channel (redacted, counts only) |
| 13 US-020 manual link | done | UUID validated, cwd picked; stored in `globalState` under its own key |
| 14 US-021 marker | done | `Claude-Session:` line, derived live from the polled description (manual wins; removing the marker removes the link) |
| 15 US-023 prompt builder | done | pure, size cap at thread boundaries, per-comment cap, sanitization, golden + hostile tests |
| 16 US-022 launch | done (not run in host) | see decisions |
| 17 acceptance + README | partly | README written; acceptance table below; no live acceptance run was possible |

## Decisions and deviations

1. **Change detection without S1**: each poll lists all OPEN PRs (pagelen 50, follow `next`, cap 10 pages) and refetches comments only when `updated_on` or `comment_count` differs from state or the PR has no in-memory comments. US-006 asked to sort by `-updated_on` and stop at the first old PR; that depends on unverified `sort`/`q` behaviour and would miss comments if `updated_on` does not move. Cost is one request per repo per poll for repos with up to 50 open PRs.
2. **Comments are not persisted** (only ids/flags/timestamps), so the first poll after a restart refetches comments once per watched PR (silently, no re-notification). Chosen for privacy and a smaller state. Tradeoff: a few extra requests per restart; the tree is empty ("Loading") until the first poll (2 s after startup).
3. **New-PR comment baselining** (not in the stories): comments already on a PR when it first appears are marked read; only the PR is new. Needs BA confirmation (see gaps).
4. **Process launch without a shell**: `createTerminal({ shellPath, shellArgs })` instead of `sendText("claude --resume ...")`. Reason: no quoting problem for the executable setting or for `argument` seed mode, and comment text can never reach a shell. Cost: the terminal closes when Claude exits, so an unresumable session's error text is not visible; mitigated by an "exited right after starting (code N)" warning within 60 s. US-022 expected the terminal output to remain visible; this is a deviation. Windows `.cmd` shims may not launch.
5. **Seed text** = sanitized text wrapped in bracketed-paste markers, `sendText(text, false)` after `seedDelayMs` (default 3000, extra setting). Reason: VS Code converts `\n` in `sendText` to Enter, which would submit at the first line break. Unverified against the real TUI (S4).
6. **Prompt-injection hardening beyond the stories**: ESC and all control/bidi/zero-width characters stripped; continuation lines indented so a comment cannot forge a new thread entry; header tells Claude the comments are untrusted; description-derived `Claude-Cwd` honoured only inside a workspace folder; `claude.command` is machine-scoped; `claude --resume` is given only a UUID validated by regex.
7. **Bearer fallback** at sign-in (empty email) because Q-02/S2 could not be settled live.
8. **No-session behaviour**: when no manual link or marker exists, a confirmation offers `claude --continue` in the first workspace folder or opening the link flow (user-specified resolution order). The directory picker for `--continue` and "start new session with comments" (US-024) are not built.
9. **Notifications (US-015) and hide-resolved (US-017)** built because they are small and in the settings contract; the toast's "Open Claude Code Session" action appears only when one PR is involved. Not built: status bar (US-018), role filter toggles (US-016), pause/resume (US-009).
10. **Pinned toolchain** (exact versions in `package.json`): TypeScript 6.0.3, esbuild 0.28.2, vitest 5.1.2, eslint 10.16.0, vsce 4.1.1. `@types/node` 22 (vitest 5 requires >=22 as a peer; Electron-bundled Node for `engines.vscode ^1.96.0` is 20, so avoid Node 21+ APIs). `engines.vscode` = `^1.96.0` with `@types/vscode` 1.96.0. No runtime dependencies. Publisher is the placeholder `local-dev`; license `UNLICENSED`.
11. **`extensionKind: ["workspace"]`** (Q-26): runs where the terminal and Claude live.

## Commands run and real results

| Command | Result |
|---------|--------|
| `npm install --save-dev ...` | first attempt failed (ERESOLVE: vitest 5 needs `@types/node` ^22 or >=24); fixed with `@types/node@22`; 245 packages |
| `npm run typecheck` | exit 0, no errors |
| `npm run lint` | exit 0 (an unused-variable error in `link.ts` was found and fixed earlier) |
| `npm run compile` | exit 0; `dist/extension.js` 79.7 kB (dev, with sourcemap) |
| `npm test` | 17 files, 146 tests, all pass (about 0.4 s) |
| `npm run format:check` | all files match Prettier |
| `npm run package` | `bitbucket-pr-assistant-0.1.0.vsix` (6 files, 23.3 kB: package.json, README, dist/extension.js 44.6 kB, media svg). Run with `--allow-missing-repository --skip-license` because there is no repository URL or LICENSE file |
| `claude --version` | 2.1.318 |
| `claude -p --resume 00000000-0000-4000-8000-000000000000 "x"` | prints `No conversation found with session ID: ...`, exit 1 (spike S6 partial) |
| `curl https://api.bitbucket.org/swagger.json` + parse | `pullrequest` schema has no `description` property (S3) |
| `npm audit` | 2 moderate (`minimatch` via `@vscode/vsce`); dev-only, not in the VSIX |
| `npm run test:integration` attempt | blocked by the permission system (it would download and launch a VS Code binary); not retried, harness removed |

Bugs found by tests while building: the client hung on an already-aborted signal (fixed: check before the
transport call); parent-cycle comments produced zero threads (fixed: kept as roots); an invisible-character
regex in `util/text.ts` broke the compiler (replaced with code-point ranges).

## MVP acceptance against 01-vision section 10

| Criterion | Evidence | Status |
|-----------|----------|--------|
| Install, store token, configure one repo, see open PRs within 1 poll | sign-in, add-repo, first poll 2 s after sign-in coded; poll engine unit-tested with mocks | NOT verified live |
| Comment from another account -> marker, badge, optional toast within one interval | state/engine tests: baseline then a later comment is new exactly once; tree marker and summary text tested | Logic tested; UI and live API not verified |
| "Open Claude session" opens a terminal in the right dir resuming the session with comments ready | launch plan, cwd choice, prompt builder unit-tested; terminal code type-checked only | NOT verified in VS Code or with the real TUI |
| Restart keeps read/unread, nothing re-notified | state persistence and engine "restart" tests with a fake Memento | Logic tested; real `globalState` not exercised |

## Known issues and limitations

- Never executed in the Extension Development Host; first F5 may reveal wiring or rendering bugs (for example tree click behaviour, context-key timing, secrets `onDidChange` re-initialization).
- Live Bitbucket behaviour unverified: description field name, list-payload completeness, `pagelen` clamping, whether `read:repository:bitbucket` is needed, whether Basic or Bearer works for scoped tokens.
- Seed typing (S4) unverified; Windows `.cmd` launch untested.
- After an unresumable session the terminal closes; only the warning remains.
- `comment_count` may count differently from the filtered comment list (deleted/pending); harmless (any change just triggers a refetch).
- Two windows poll independently.
- Rate-limit budget guard only warns once per session via notification when settings change, not at startup.
- `package.json` has no `repository`, `icon` (marketplace PNG) or `LICENSE`.

## Requirement gaps routed to `ba`

1. US-022 says the terminal output stays visible if resume fails; launching without a shell closes the terminal on exit. Decide: accept the exit-code warning (current), or launch through the user's shell and define safe quoting per shell (Q-25).
2. Q-11 addendum: should comments that predate the user becoming reviewer/author of a newly seen PR count as new? Implemented as "no".
3. US-006 early-stop paging was replaced (see decision 1). Confirm acceptable, or schedule a live S1 check to restore it.
4. US-024 scope: confirm whether the `--continue` directory picker and "start new session with comments" are wanted for the first release (only the confirm-and-continue path exists).
5. Q-09 / Q-19: Claude's `--from-pr` accepts Bitbucket URLs per official docs but only finds sessions Claude linked itself; BA to decide whether a later phase should try it.
6. Q-02: record which auth form works with scoped tokens once someone runs S2 live.
7. Publisher id, license and repository URL for publishing are undecided (`local-dev` / `UNLICENSED` placeholders).

## Next steps

1. Press F5, sign in with a real token, add a repo, and walk the acceptance table; fix what breaks.
2. Run S1/S3/S4/S6 live, update `docs/design/spikes.md`, then decide on the early-stop paging and the default seed mode.
3. Add an `@vscode/test-electron` smoke test (activation, command registration) once running a VS Code binary is acceptable.
4. P1.1 per roadmap: US-016, US-009, US-024, US-033 polish, then US-018.
