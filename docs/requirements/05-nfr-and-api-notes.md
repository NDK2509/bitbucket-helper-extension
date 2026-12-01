# 05 - Non-Functional Requirements and Bitbucket Cloud API Notes

Status: draft v1 (BA) - 2026-11-30.
Verification: endpoints, parameters, scopes and schemas below were read from the official Bitbucket Cloud OpenAPI/Swagger document at `https://api.bitbucket.org/swagger.json` (fetched 2026-11-30). Rate-limit and token facts come from Atlassian support pages (links at the end). Items I could NOT confirm from official sources are tagged `UNVERIFIED:` - the developer must test them against the live API before relying on them. The developer.atlassian.com pages are JavaScript-rendered and could not be fetched as text, so filtering syntax is only partly confirmed (see 2.3).

## 1. Non-functional requirements

### 1.1 Security
| ID | Requirement |
|----|-------------|
| NFR-S1 | Credentials (email + API token) are stored only in VS Code `SecretStorage`. Never in settings, `globalState`, files, env vars set by the extension, logs or telemetry. |
| NFR-S2 | Request the minimum token scopes: read-only (`read:pullrequest:bitbucket`, `read:user:bitbucket`; add `read:repository:bitbucket` only if a verified endpoint needs it). Auto-discovery adds `read:workspace:bitbucket` and `read:repository:bitbucket` (section 7.6). The extension performs no write calls to Bitbucket. |
| NFR-S3 | HTTPS only, host allowlist `api.bitbucket.org` (and `bitbucket.org` for opening links). Do not follow redirects to other hosts with the Authorization header. |
| NFR-S4 | Logs/Output channel never contain the Authorization header, token, comment bodies or code. Log only counts, IDs, status codes, durations, rate-limit headers. |
| NFR-S5 | Comment text is untrusted input (written by other people). It is never executed, never interpolated into a shell command line, and rendered in the tree as plain text (no Markdown/HTML trust). When seeded into a Claude terminal it is only sent after an explicit user click, and by default is placed in the terminal input for the user to review and submit. |
| NFR-S6 | The extension never launches Claude Code with permission-bypass flags and never presses Enter on the user's behalf in the default `seedMode`. |
| NFR-S7 | Session-store scanning (US-025) is read-only, local, limited to the chosen cwd's directory, and never transmits content. |
| NFR-S8 | Dependencies: minimal, pinned, no runtime network calls other than Bitbucket. |
| NFR-S9 | Workspace Trust: in an untrusted workspace, do not start polling for repos taken from workspace-level settings and do not launch terminals (declare `capabilities.untrustedWorkspaces` accordingly; developer decides and documents). |

### 1.2 Performance and resource use
| ID | Requirement |
|----|-------------|
| NFR-P1 | Activation is lazy and non-blocking (no network call on the activation path; first poll scheduled after activation). |
| NFR-P2 | A poll with no changes makes at most one list request per watched repo (plus `GET /user` once per session). In auto/both mode (section 7): one request per included workspace (authored) + one per hot/explicit repo per tick; cold repos only via the budgeted sweep. |
| NFR-P3 | No overlapping polls; requests are sent sequentially, not concurrently (Atlassian recommends sequential requests). |
| NFR-P4 | Tree refresh is incremental/cheap; polling work runs off the UI path and never blocks the extension host for more than ~50 ms per tick. |
| NFR-P5 | Use `pagelen` to cut page counts and the partial-response `fields` parameter (see 2.4, UNVERIFIED for these endpoints) to shrink payloads. |
| NFR-P6 | Request timeout 20 s; abort on deactivate. |

### 1.3 Reliability and offline behavior
| ID | Requirement |
|----|-------------|
| NFR-R1 | Offline/network failure: keep showing last known data with "last updated" timestamp; retry with backoff; never throw to the user. |
| NFR-R2 | State (`globalState`) is versioned; corrupt/unknown state is reset with a log line, not a crash. |
| NFR-R3 | Clock skew: use server timestamps (`updated_on`) with a safety overlap (e.g. 60 s) when computing "since last poll", and de-duplicate by comment ID so overlap never causes double notification. |
| NFR-R4 | Deleted/force-pushed/stale data: comments with `deleted: true` are dropped; inline comments may point at lines that moved - display path and line as given, never assume the line still matches. |
| NFR-R5 | Large PRs (many comments): paginate via `next` links with a hard cap (e.g. 500 comments/PR/poll) and show "N more on Bitbucket". |

### 1.4 Privacy
| ID | Requirement |
|----|-------------|
| NFR-V1 | No telemetry in the MVP. If added later, opt-in and documented. |
| NFR-V2 | Document exactly what leaves the machine: requests to Bitbucket (read-only) and, only when the user launches Claude Code, the seeded comment text via the user's own Claude Code setup. |

### 1.5 Compatibility and quality
- VS Code engine version, Node target and esbuild bundling decided by the developer and recorded in `docs/design/`.
- Unit tests for: API client (mocked), poll diffing, unread state, prompt builder (including hostile comment text), link resolution. Lint/build/test must pass before a story is reported done.
- Accessibility: tree items have text labels, not color alone, for new/unread.

## 2. Polling and rate limits

### 2.1 Limits (from Atlassian support pages)
- One-hour **rolling window**. Authenticated calls are counted **per user ID**; unauthenticated per IP (60/hour anonymous).
- Repository data (`/2.0/repositories/*`): **1,000 to 10,000 requests/hour** depending on scaling; baseline 1,000/hour for a normal user. Scaled limits (extra 10/hour per paid user above 100, cap 10,000) apply only to workspace/project/repository access tokens and Forge `asApp`, not to personal API tokens.
- Atlassian states limits are subject to change (possibly dynamically).
- Exceeded -> HTTP 429 "Rate limit for this resource has been exceeded."
- Headers: `X-RateLimit-Limit` (hourly limit for the endpoint) and `X-RateLimit-NearLimit` (`true` when under 20% remaining; only on some endpoints). A `Retry-After` header was not confirmed for Bitbucket: `UNVERIFIED:` handle it if present, otherwise exponential backoff.
- Atlassian recommends: webhooks instead of polling, a few seconds' delay between frequent calls, `pagelen` pagination, sequential requests, >=1 s between mutating requests.

### 2.2 Budget math (ASSUMPTION)
- Interval 120 s -> 30 ticks/hour. With R watched repos and no changes: 30 x R list calls/hour (R=5 -> 150/hour, 15% of a 1,000 budget).
- Each changed PR adds 1 comments call (more if paginated). With 20 changed PRs/hour that is about 20 more.
- Conclusion: default 120 s and R up to ~10 is comfortable; the minimum interval of 30 s with 10 repos would use 1,200/hour and exceed the budget, so the extension must warn when `R x (3600 / interval) > 600` (60% of baseline) and the developer should enforce that guard (suggest raising interval).

### 2.3 Incremental strategy (to implement and verify)
1. List PRs per repo: `GET /repositories/{workspace}/{repo_slug}/pullrequests?state=OPEN&sort=-updated_on&pagelen=50` and stop paging at the first PR not newer than the last poll. The `state` parameter (repeatable) and the existence of filtering/sorting for this endpoint are confirmed in the spec text ("supports filtering and sorting... `q`, `sort`"). `sort=-updated_on` and the `q` date syntax (`q=updated_on > 2026-...T...`) come from Atlassian community/staff answers: `UNVERIFIED:` against the official filtering page; the developer must confirm. Community reports mention that combining several `q` conditions can misbehave; test before use.
2. For PRs whose `updated_on` or `comment_count` changed, fetch comments: `GET .../pullrequests/{id}/comments` (oldest-first by default; `sort` supported; can also be filtered with `q`). Diff by comment `id` against stored IDs.
3. `UNVERIFIED:` whether PR `updated_on` changes when a comment is added (Q-16). If not, polling cost is higher: use `comment_count` (confirmed present on the PR object) as the change signal, or the activity endpoint below.
4. Alternative single call per repo: `GET /repositories/{workspace}/{repo_slug}/pullrequests/activity` - "paginated list of the pull request's activity log" for the repo, returning reviewer comments, updates, approvals, request-changes (the internal variant also includes tasks/attachments). Could replace steps 1-2 with one call; the developer should evaluate its ordering/paging on a real repo and compare cost.

### 2.4 Pagination and partial responses
- Paginated objects carry `size` (optional), `page` (optional), `pagelen`, `next`, `previous` (schema `paginated_pullrequests`). Follow `next` verbatim; do not build page URLs yourself. Max `pagelen` varies by endpoint (Atlassian: use e.g. `pagelen=100`; the per-endpoint max is `UNVERIFIED:`).
- `fields=` partial responses: general Bitbucket feature, `UNVERIFIED:` for these endpoints - test and use if it works (must keep `id`, `updated_on`, `links.html.href`, `content.raw`, `user`, `parent`, `inline`, `resolution`, `deleted`).
- ETag/conditional requests: not confirmed for these endpoints; do not rely on them.

## 3. Endpoints needed (MVP) - verified against swagger.json

All are `GET`, base `https://api.bitbucket.org/2.0`. Swagger security for each lists OAuth2 scope `pullrequest`, Basic, and api_key. For scoped API tokens the equivalent granular scope is `read:pullrequest:bitbucket` ("Viewing pull requests and commenting on them"; per Atlassian's API token permissions page).

| Purpose | Endpoint | Notes |
|---------|----------|-------|
| Who am I (validate, get account id/uuid for "authored by me" and "my own comments") | `GET /user` | Swagger scope: OAuth `account`; for tokens `read:user:bitbucket`. |
| List PRs in a repo | `GET /repositories/{workspace}/{repo_slug}/pullrequests` | Query: `state` (repeatable; default OPEN only). Supports `q`, `sort`, `page`, `pagelen`. |
| PR details (description for the session marker, branches, reviewers) | `GET /repositories/{workspace}/{repo_slug}/pullrequests/{pull_request_id}` | The list response already contains the PR object fields below; use this only if the list omits `description` (`UNVERIFIED:` list payload completeness; swagger schema lists `summary` and `rendered`, and the PR object has no field literally named `description` in the schema properties I extracted - see 3.2). |
| Comments of a PR (global, inline, replies) | `GET /repositories/{workspace}/{repo_slug}/pullrequests/{pull_request_id}/comments` | "includes both global, inline comments and replies"; default oldest first; `sort`/`q` supported. |
| Single comment | `GET .../pullrequests/{id}/comments/{comment_id}` | For deep refresh if needed. |
| Repo activity log (alternative) | `GET /repositories/{workspace}/{repo_slug}/pullrequests/activity` | See 2.3.4. |
| Per-PR activity log (alternative) | `GET .../pullrequests/{id}/activity` | |
| PRs authored by a user in a workspace (now Must for auto mode, US-049; supersedes US-004) | `GET /workspaces/{workspace}/pullrequests/{selected_user}` | Authored PRs only; spec declares only `state`. See section 7.2. |
| Diffstat / commits (not MVP) | `GET .../pullrequests/{id}/diffstat`, `.../commits` | For later auto-fix. |

Later-phase write endpoints seen in the spec (do NOT use in MVP): `POST .../pullrequests/{id}/comments` (create comment/reply; the spec lists OAuth scope `pullrequest` for it, not `pullrequest:write` - confirm the token scope needed before use), `POST .../comments/{comment_id}/resolve` (resolve thread), `PUT .../comments/{comment_id}`. Note `POST .../resolve` is documented; an "unresolve" operation was not seen in the endpoints extracted - `UNVERIFIED:` (relevant to US-041).

### 3.1 Comment fields used (swagger `pullrequest_comment`)
`id`, `created_on`, `updated_on`, `content.raw|markup|html`, `user` (account), `deleted`, `parent` (reply threading), `inline` {`path`, `from`, `to`, `start_from`, `start_to`}, `links.html.href`, `links.self.href`, `pullrequest` (id, title, links), `resolution` {`user`, `created_on`}, `pending` (boolean - pending/draft review comments; `UNVERIFIED:` whether other users' pending comments are returned; the extension must not show another user's pending comments if they appear).
Mapping: thread root = comment with no `parent`; resolved = `resolution` present; inline = `inline` present; line to use = `inline.to` (new file) else `inline.from`.

### 3.2 Pull request fields used (swagger `pullrequest`)
`id`, `title`, `state` (OPEN, MERGED, DECLINED, SUPERSEDED), `draft`, `author`, `source` / `destination` (branch + repo), `reviewers`, `participants`, `comment_count`, `task_count`, `created_on`, `updated_on`, `links.html.href`, `summary`, `rendered`, `close_source_branch`, `merge_commit`, `closed_by`, `reason`, `queued`.
`UNVERIFIED:` which field carries the PR description text (swagger shows `summary` {raw, markup, html} and a `rendered` block). Bitbucket UI "description" is expected to be `description` in responses (the pull request create/update body documents it) - the developer must inspect a real response and fix this note. The session marker (US-021) is parsed from that field.

## 4. Authentication notes

- App passwords: Atlassian announced the transition to API tokens. Official blog: creation of new app passwords stopped 2025-09-09; app passwords stop working 2026-06-09. A later community notice (not an official docs page I could fetch) says the date moved to 2026-07-28 with brownouts from 2026-06-09. Either way, as of 2026-11-30 do not build on app passwords.
- API tokens (Atlassian support, "Using API tokens"): two documented ways: HTTP Basic with Atlassian account email + API token, or `Authorization: Bearer <api_token>` (no email needed). Tokens "must have scopes"; they can have an expiry date set at creation. For Bitbucket REST, scopes are granular `read:pullrequest:bitbucket` etc.
- Rate limiting counts requests "against that user" for email+token, "against the OAuth consumer" for OAuth, and each access token has its own allowance.
- Alternative later: OAuth 2 (authorization code; endpoints `https://bitbucket.org/site/oauth2/authorize` and `/site/oauth2/access_token` per the spec) - not MVP.
- `UNVERIFIED:` whether scoped API tokens in Basic form need the `read:repository:bitbucket` scope in addition to pull-request scope to call the PR list endpoint. Developer: test with the minimum set and document the result in the README.

## 5. Claude Code CLI facts used (verified locally, `claude --help`, version 2.1.318)

| Fact | Source |
|------|--------|
| `claude [options] [prompt]` - positional prompt argument | `claude --help` usage |
| `-r, --resume [value]` resume by session ID or name, or picker | help |
| `-c, --continue` continue most recent conversation **in the current directory** | help |
| `--session-id <uuid>` use a specific session ID (valid UUID) | help |
| `--fork-session` new session ID when resuming | help |
| `-n, --name <name>` display name for the session | help |
| `--from-pr [value]` resume a session linked to a PR by number/URL (GitHub-oriented? Bitbucket support UNVERIFIED) | help |
| Sessions stored at `~/.claude/projects/<cwd with / replaced by ->/<session-id>.jsonl` | observed on disk; NOT a documented contract |
| `CLAUDE_CODE_SESSION_ID` env var present in the Claude Code tool shell | observed; NOT a documented contract |
| VS Code extension URI handler `vscode://anthropic.claude-code/open` with optional `prompt` (URL-encoded; "pre-filled but not submitted automatically") and `session` (resume a session "from the folder open in VS Code"; unknown session starts a fresh conversation; an already open session tab is focused; resume across worktrees needs Claude Code v2.1.300+). Command `claude-vscode.sidebar.open` accepts `prompt` (v2.1.330+) but targets the sidebar, not a tab. Length limit, multi-line handling and combined parameters UNVERIFIED (spike S16) | official docs `https://code.claude.com/docs/en/vs-code`, read 2026-12-01 (page read in part) |

Implication: resume is effectively per working directory, so the link must store `cwd` (or resolve it), and launching must use that directory as the terminal `cwd`.

## 6. Out of scope for NFR (MVP)
Webhooks, telemetry, localization, Server/DC, OAuth, multi-window coordination of polling (two VS Code windows will each poll; accept and document; developer may add a simple lock in `globalState` later). NOTE: with auto-discovery (section 7) multi-window traffic matters more; see US-063.

## 7. Auto-discovery of "all PRs relevant to me" (added 2026-11-30, phase P1.2)

Requirement: [US-047..US-063](02-user-stories.md) (epic E7). Verification method for this section: swagger.json (`https://api.bitbucket.org/swagger.json`, fetched 2026-11-30, read in chunks; the document is ~890 KB) plus Atlassian community/support announcements. developer.atlassian.com pages (filtering, pagination, partial responses) are JavaScript-rendered and could NOT be fetched, so `q`/`fields`/`pagelen` behavior is `UNVERIFIED:` unless stated.

### 7.1 Key finding: Bitbucket Cloud has no "my PRs" endpoint

| Candidate | Status | Evidence |
|-----------|--------|----------|
| `GET /2.0/pullrequests/{selected_user}` (my PRs across ALL workspaces) | **REMOVED** (404 since 2025-02-20). Not present in swagger.json. | Atlassian community reminder "List pull requests for a user API removal"; swagger path list checked (only `/addon`, `/hook_events`, then `/repositories/{workspace}...`). Do not use. |
| `GET /2.0/repositories` (all repos I can see) | **REMOVED/absent** | Absent from swagger; Atlassian "End of Life for Cross-Workspace APIs" post: old APIs EOL 2026-04-14 (brownouts from 2026-03-23, originally 2026-02-27). |
| `GET /2.0/user/permissions/repositories`, `GET /2.0/user/permissions/workspaces`, `GET /2.0/workspaces` | **REMOVED/absent** (cross-workspace family) | Same post and swagger path list. |
| Dashboard-style endpoint ("PRs where I am author/reviewer/participant") | **None in Cloud.** The Data Center REST API has `/dashboard/pull-requests`; it does not exist on Cloud. The Bitbucket web UI dashboard uses internal, undocumented endpoints - must NOT be used. | Search of Atlassian docs; no such path in swagger. |
| "PRs where I am a reviewer" endpoint | **None.** Only per-repo list + `q` filter, or per-PR details. | Swagger; community threads (third-party tool `bbr` states "Bitbucket Cloud has no reviewer endpoint"). |

Consequence: authored PRs are cheap (per workspace); reviewer coverage is inherently per-repository and is the budget driver.

### 7.2 Endpoints to use (verified against swagger.json unless tagged)

All `GET`, base `https://api.bitbucket.org/2.0`. Token scopes are the granular `x-atlassian-oauth2-scopes` values from the spec.

| # | Purpose | Endpoint | Params | Token scope | Pagination / cost |
|---|---------|----------|--------|-------------|-------------------|
| E-1 | My identity (uuid) | `GET /user` | - | `read:user:bitbucket` | 1 call per session (already in MVP) |
| E-2 | My workspaces | `GET /user/workspaces` | `sort` (only `slug`), `administrator` (bool) | `read:workspace:bitbucket` | Paginated (`paginated_workspace_access`; items `{administrator, workspace{slug, uuid, type, links}}`). 1 call for <= pagelen workspaces. Cache 24 h. |
| E-3 | Authored PRs in one workspace | `GET /workspaces/{workspace}/pullrequests/{selected_user}` | `state` (repeatable: OPEN, MERGED, DECLINED, SUPERSEDED; default OPEN). Description says filtering/sorting supported but only `state` is declared in the spec: `q`, `sort`, `pagelen` = `UNVERIFIED:`. `selected_user` accepts braced UUID or Atlassian account id. | `read:pullrequest:bitbucket` (spec lists auth type `api-token` only, i.e. works with API tokens) | `paginated_pullrequests`. 1 call per workspace when <= 50 open authored PRs (PR page size 50 is used by the MVP and reported by a third-party tool as the max; official max `UNVERIFIED:`). Returns the full PR object incl. `destination.repository` and `source`. |
| E-4 | Repos I can access in a workspace (non-admin) | `GET /user/workspaces/{workspace}/permissions/repositories` | `q` (e.g. permission or repository name), `sort` | `read:repository:bitbucket` (spec: OAuth `account` + `repository`) | `paginated_repository_permissions`, items `{type, user, repository, permission}` where permission in admin/write/read. "Public repositories without an explicit grant are excluded". `pagelen` max and `fields` support `UNVERIFIED:`. Cache 24 h. |
| E-4b | Fallback repo list | `GET /repositories/{workspace}?role=member` | `role` (admin, contributor, member, owner; `member` = read access), `q`, `sort` | `read:repository:bitbucket` | Counted in the 1,000/h `/repositories/*` bucket. Whether it includes public repos I merely can read, and the page max, are `UNVERIFIED:`. |
| E-5 | Reviewer/participant PRs in one repo | `GET /repositories/{workspace}/{repo_slug}/pullrequests?pagelen=50&q=<filter>` | `state` (repeatable), `q`, `sort`, `page`, `pagelen`. Candidate filter: `state="OPEN" AND reviewers.uuid="{uuid}"` | `read:pullrequest:bitbucket` (and possibly `read:repository:bitbucket`: S2) | 1 call per repo (more only if > 50 matches). `UNVERIFIED:` that `reviewers.uuid` is a filterable path (docs: "every element in the JSON schema can be used as filter"; a community report says `reviewers.nickname` returned nothing, `q=reviewers=null` is staff-confirmed, and `author.uuid="{...}"` has an official example). A third-party tool reports Bitbucket **ignores the `state` query parameter when `q` is present**, so state must go inside `q` (`UNVERIFIED:`). |
| E-6 | Comments, PR details | as section 3 | - | `read:pullrequest:bitbucket` | unchanged |

NOT usable for discovery: `GET /workspaces/{workspace}/permissions/repositories` (admins only; 403 for others), `GET /workspaces/{workspace}/projects` (adds nothing), `GET /repositories/{workspace}/{repo}/pullrequests/activity` (per repo, same cost as E-5, no reviewer filter).

### 7.3 Open API risks that gate the design (spikes S7-S12 in [04-roadmap](04-roadmap.md))

| Risk | Impact | Resolution path |
|------|--------|-----------------|
| R-1 `UNVERIFIED:` the PR **list** payload may omit or empty `reviewers`/`participants` (a 2020 Atlassian community post says list responses lack them while `GET .../pullrequests/{id}` has them). **The shipped MVP classifies "Reviewing" from the list payload** (`src/poll/pollEngine.ts` `classify`), so the existing Reviewing group may be silently empty. | Reviewer discovery impossible by client-side classification without extra calls; MVP bug | S7 (live). Mitigations in order: `fields=+values.reviewers,+values.participants` (the `+` prefix is community-confirmed on another field, `UNVERIFIED:` here); server-side `q` filter (E-5); per-PR GET (cost = number of open PRs, last resort, hot repos only). |
| R-2 `UNVERIFIED:` `q=reviewers.uuid=...` support and `state`-ignored-when-`q`-present | Wrong results (all PRs, or merged PRs) | S8. Always keep a client-side post-filter when the payload has `reviewers`; if the payload lacks them and S8 fails, reviewer discovery is limited to hot/explicit repos (US-050 AC). |
| R-3 Rate-limit bucket for non-`/repositories/*` calls (`/user/*`, `/workspaces/*`) is not documented | Budget math may be pessimistic or optimistic | Assume ONE shared 1,000/h per-user budget (pessimistic). S10 measures. |
| R-4 PRs in workspaces I am not a member of (public/external repos, fork PRs into an upstream I only read) are invisible to workspace enumeration | Incomplete "all" | Documented limitation; explicit repo list (`both` mode) covers them. |
| R-5 Token scopes for E-2/E-4 are additional to the MVP set | Sign-in prompt and README must change; existing tokens get 403 | US-055 degradation. |

### 7.4 Recommended strategy ("authored by workspace, reviewer by tiered repo sweep")

Per poll tick (default 120 s):
1. **Authored** (cheap, complete for my workspaces): for each included workspace, E-3. Cost = W calls per tick.
2. **Hot repos** = explicit repos U repos where a reviewer PR is currently tracked. Poll each every tick with E-5 (or the MVP unfiltered list for explicit repos). Cost = H calls per tick.
3. **Cold repos** (all other accessible repos): visited in a persisted round-robin by the sweeper using E-5, limited to a request budget per hour. A repo where a match is found becomes hot. Cost = S calls per hour (configurable, default 200). Full coverage period = `R_cold / S` hours.
4. **Repo list** (E-2 then E-4 per workspace) is cached 24 h, refreshed on manual rescan, on 404 from a repo, and at startup only when the cache is older than the TTL.
5. **Governor** counts own requests in a rolling hour and enforces priority: authored > hot > comments > cold sweep. If hot+authored alone exceed the budget, the interval is stretched (x2 steps, max 15 min) and the user is told.
6. Comments are fetched exactly as in the MVP for changed tracked PRs (E-6).

Trade-off (explicit, for the user to accept - Q-30): a reviewer assignment in a **cold** repo is noticed within one sweep period (about 45 min for 150 repos at the default 200 req/h) rather than within one tick. Authored PRs and hot/explicit repos stay within one tick.

Alternatives rejected: (a) unfiltered list of every repo each tick (R x 30 req/h: 150 repos = 4,500/h, exceeds the limit); (b) per-PR GET of every open PR in every repo (worse); (c) webhooks (needs a public endpoint, Q-18); (d) internal dashboard endpoints (undocumented, ToS/stability risk); (e) email/notification scraping (out of scope).

### 7.5 Budget math (rolling 1,000 requests/hour baseline; extension target <= 600/h = 60%)

Symbols: `P = 3600/interval` ticks per hour (30 at 120 s); `W` included workspaces; `H` hot repos; `S` sweep budget per hour; `Cm` comment/detail fetches per hour (assume 40); `D` discovery refresh per hour (workspace list + repo list pages, amortised over the 24 h TTL, about 0.3-5/h plus a one-off startup burst of `W + ceil(R/pagelen) x W`).

`requests/hour = P x (W + H) + min(S, needed) + Cm + D`, where `needed = R_cold x (3600 / sweep_period_s)`.

| Scenario | W | R (accessible repos) | H | interval | P(W+H) | sweep (cap 200) | Cm | Total | % of 1,000 | Full-sweep period |
|----------|---|----------------------|---|----------|--------|-----------------|----|-------|------------|-------------------|
| Small | 1 | 20 | 3 | 120 s | 120 | 17 repos x 4/h = 68 | 20 | ~210 | 21% | 15 min |
| Medium | 3 | 150 | 8 | 120 s | 330 | 200 | 40 | ~570 | 57% | ~43 min (142 cold / 200 per h) |
| Large | 8 | 800 | 15 | 120 s | 690 | 200 | 40 | ~930 | 93% (over target) | ~4 h |
| Large, governed | 8 | 800 | 15 | 240 s (auto-stretched) | 345 | 200 (floor 40) | 40 | ~585 | 59% | ~4 h |

Cold-start: first run with R=150, W=3 costs about 3 (workspaces + authored) + 3 x 2 (repo pages) + one sweep pass at the sweep rate (not a burst). A manual "Rescan now" is a deliberate burst of R sequential calls (>= 1 s apart) and asks for confirmation above 100 repos.
Guard formula replacing the MVP's `R x 3600/interval > 600` warning: warn/stretch when `P x (W + H) + Cm + sweep_floor(40) > 600`.
Never send concurrent requests (NFR-P3 unchanged). 429 handling unchanged (US-008); a 429 also pauses the sweeper for the backoff period.

### 7.6 Scopes for auto mode (API token)

| Capability | Scopes |
|------------|--------|
| Existing MVP | `read:user:bitbucket`, `read:pullrequest:bitbucket` (+ `read:repository:bitbucket` only if 403, S2) |
| Authored discovery | + `read:workspace:bitbucket` (E-2) |
| Reviewer discovery (repo list) | + `read:repository:bitbucket` (E-4/E-4b). Atlassian: PR read "does not imply" repository read. |
All read-only; no write scope is added (NFR-S2 holds).

### 7.7 Discovery-specific NFRs

| ID | Requirement |
|----|-------------|
| NFR-D1 | Total own request rate is measured (rolling 60 min) and never exceeds the configured budget (default 600/h); the sweeper yields first. |
| NFR-D2 | Discovery caches (workspace slugs/uuids, repo slugs, sweep cursor, negative cache for 403/404 repos) hold only identifiers - no PR titles or comment text - in `globalState` with the existing versioned-state rules. |
| NFR-D3 | Workspace slugs, repo slugs and display names from the API are untrusted: plain-text rendering, `encodeURIComponent` in every URL path segment, `next` URLs validated against the host allowlist (existing NFR-S3). |
| NFR-D4 | Sweeping is sequential, cancellable, resumes from the persisted cursor, never blocks the extension host (> ~50 ms per step, NFR-P4) and stops on sign-out, pause, or Workspace Trust loss. |
| NFR-D5 | Include/exclude settings that widen or narrow discovery are `restricted` in untrusted workspaces like `bitbucketPr.repositories`. |
| NFR-D6 | Logs record counts only (workspaces, repos, requests/hour, sweep progress). Repo names may appear (they are identifiers, not content); never PR titles/comments. |
| NFR-D7 | Behavior when the repo cap (`maxRepositories`, default 300) is hit is explicit (warning node + one notification), never silent truncation. |

## 8. PR status dots: approvals, conflicts, merge-ready (added 2026-12-01)

Requirement: [US-071..US-087](02-user-stories.md). Verification: swagger.json read in 100 KB segments via a summarizing fetch on 2026-12-01 (quotes are the tool's paraphrase of the spec, so re-check names on the live spec before coding); web search for community material. Everything not in the spec is `UNVERIFIED:`.

### 8.1 Verified in swagger.json
| Fact | Detail |
|------|--------|
| `participant` schema | "Object describing a user's role on resources like commits or pull requests." Props: `user` (account), `role` enum PARTICIPANT / REVIEWER, `approved` boolean, `state` enum `approved` / `changes_requested` / null, `participated_on` (for approvers the approval time; for others the last comment time or null). |
| `pullrequest.participants` | Collaborators = explicit reviewers, plus non-reviewers who commented, plus non-reviewers who approved. "For performance reasons, the API only returns this list when an API requests a pull request by id." So approval state is NOT in the list payload (ties to R-1/S7). `pullrequest.reviewers` holds accounts only (no approval flag). |
| `pullrequest.updated_on` | "The ISO8601 timestamp the request was last updated." Which actions bump it is not stated (approve, unapprove, request-changes, new comment, destination change). |
| Approve / unapprove | `POST` and `DELETE .../pullrequests/{id}/approve` (write scope `write:pullrequest:bitbucket`). Request changes: `POST`/`DELETE .../pullrequests/{id}/request-changes`, response is the `participant` object. Not used in this feature (read-only). |
| Conflicts | `GET /repositories/{workspace}/{repo_slug}/pullrequests/{id}/conflicts`, summary "Get file conflicts for a pull request", scope `read:pullrequest:bitbucket`, only response in the spec is a 302 redirect (to the repository file-conflicts resource for the PR revspec). `paginated_file_conflicts`: `values[]` of `file_conflict` `{type, path, scenario, message}`, `scenario` enum includes content, binary, delete_modify, modify_delete, rename, directory_file, unknown; `pagelen` default 10, max 100. |
| Diffstat | `GET .../pullrequests/{id}/diffstat` (302 redirect to repository diffstat). `status` enum documented as added / removed / modified / renamed only (no conflict value). |
| Merge | `POST .../pullrequests/{id}/merge`: scope includes `write:pullrequest:bitbucket`; responses 200 (pullrequest), 202 (merge queue, poll via Location), 400, 409, 555. Out of scope (Won't). |
| Branch restriction kinds | push, delete, force, restrict_merges, require_tasks_to_be_completed, require_approvals_to_merge, require_review_group_approvals_to_merge, require_default_reviewer_approvals_to_merge, require_no_changes_requested, require_passing_builds_to_merge, require_commits_behind, reset_pullrequest_approvals_on_change, smart_reset_pullrequest_approvals, reset_pullrequest_changes_requested_on_change, require_all_dependencies_merged, enforce_merge_checks, allow_auto_merge_when_builds_pass, require_all_comments_resolved. Merge-check kinds also appear (`minimum_approvals`, `minimum_successful_builds`, `resolved_tasks`). |

### 8.2 UNVERIFIED (spike S14 / S15 in 04)
- Does approve / unapprove / request-changes change PR `updated_on`? No official statement found (docs and community searched). Design assumes NO (US-075, US-084 use interval refresh).
- Does the `fields=+values.participants` partial response return participants on the PR list? Only by-id is documented. Cost implication: one `GET .../pullrequests/{id}` per reviewer PR (and per authored PR for merge-ready) per refresh.
- `/conflicts`: meaning of an empty list (clean vs not computed), pending/async behavior, whether the 302 is followed with an API token, whether it counts against the 1,000/h bucket, and whether conflicts change when only the destination branch moves.
- The removal of the `merge` query parameter from diff/diffstat (reported 2026-09-04 in an Atlassian community deprecation notice; the page body could not be fetched, only its title and search snippets). Older community posts mention undocumented diffstat statuses ("merge conflict", "rename conflict", "local deleted", "remote deleted"); do not rely on them. No `mergeable` flag was found in the `pullrequest` schema (not exhaustively checked). A community answer states Cloud exposes no public merge-check status endpoint; POSTing to `/merge` as a probe is unsafe (it would merge).
- Branch-restriction reads (`/branch-restrictions`) permissions for non-admins, build status shape (`GET .../pullrequests/{id}/statuses` was not checked in the spec), whether authors can approve their own PR (UI normally hides the button), and how approval resets appear in the payload (Atlassian issue BCLOUD-13446 title suggests REST lag; status unknown).
- Account fields: `nickname`, `display_name`, `account_id`, `uuid` are expected on `account` objects; confirm which are present on `participants[].user` for API-token callers (privacy settings can hide fields).

### 8.3 Cost model for the dots
Reviewer PRs: R_rev x (60 / reviewRefreshMinutes) GETs/h. Authored PRs: A x 2 x (60 / mergeReady.refreshMinutes) (participants + conflicts) per hour. Example: 8 reviewer PRs at 10 min = 48/h; 5 authored at 10 min = 60/h; together about 110/h, inside the 600/h budget of section 7.5 but it must be counted in `Cm` and yield to authored/hot/comment work. Change hints, view reveal and focus refresh add a few more.

## Sources
- Pull request participants / merge / conflicts reference (swagger above); Atlassian community notice on the merge parameter removal: https://community.atlassian.com/forums/Bitbucket-articles/Deprecation-Notice-Removal-of-the-merge-parameter-from-Bitbucket/ba-p/3244556
- Community thread on checking PR conflicts: https://community.atlassian.com/forums/discussion/2361098/bitbucket-cloud-check-if-a-pull-request-has-conflicts
- Bitbucket Cloud OpenAPI spec: https://api.bitbucket.org/swagger.json
- API request limits: https://support.atlassian.com/bitbucket-cloud/docs/api-request-limits/
- Rate limit troubleshooting: https://support.atlassian.com/bitbucket-cloud/kb/bitbucket-cloud-rate-limit-troubleshooting/
- Using API tokens: https://support.atlassian.com/bitbucket-cloud/docs/using-api-tokens/
- API token permissions: https://support.atlassian.com/bitbucket-cloud/docs/api-token-permissions/
- App password deprecation: https://www.atlassian.com/blog/bitbucket/bitbucket-cloud-transitions-to-api-tokens-enhancing-security-with-app-password-deprecation
- Filtering/sorting reference (could not be rendered): https://developer.atlassian.com/cloud/bitbucket/rest/intro/#filtering
- "List pull requests for a user" API removal (2025-02-20; replacement is the per-workspace endpoint; iterate over `/user/workspaces`): https://community.atlassian.com/t5/Bitbucket-articles/Reminder-List-pull-requests-for-a-user-API-removal/ba-p/2935311
- End of Life for Cross-Workspace APIs (EOL 2026-04-14): https://community.developer.atlassian.com/t/bitbucket-cloud-announcing-end-of-life-for-cross-workspace-apis-timeline-next-steps-and-instructions-for-connect-apps/99972
- API token permissions (scope names, "does not imply" notes): https://support.atlassian.com/bitbucket-cloud/docs/api-token-permissions/
- API request limits (buckets, per-user counting): https://support.atlassian.com/bitbucket-cloud/docs/api-request-limits/
- Third-party evidence on reviewer queries (`reviewers.uuid` in `q`, `state` ignored when `q` present, PR page size 50): https://github.com/stefanvonderkrone/bbr/pull/17
- Community: list endpoint lacks reviewers/participants (2020): https://community.developer.atlassian.com/t/how-to-find-all-pull-requests-on-which-i-am-a-reviewer/34704
