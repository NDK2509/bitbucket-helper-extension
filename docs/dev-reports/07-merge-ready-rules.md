# 07 - Merge-ready rules: configurable approvals, per-repo rules, notification

Follow-up to 06. User clarification (verbatim): "I mean I can setting the number of approvals and who must be in
the approval to notify me that the PR can be merged". Stories touched: US-081, US-082 (rule + configuration),
US-087 (toast only; no Merge button), Q-65/Q-67/Q-68/Q-72. Design: `docs/design/merge-ready-rules.md`.

## What changed (behaviour)

1. **`bitbucketPr.mergeReady.minApprovals`** (default 2): TOTAL approvers except the author and me, required
   approvers included. `requiredApprovers` unchanged (default `["Rikai.Thoan"]`, user scope). Naming more people
   than the count raises the count. `minOtherApprovals` stays as a deprecated alias (manifest `deprecationMessage`),
   read only while the user never set `minApprovals`: total = `required.length + minOther` (cleaned list), identical
   to the old behaviour. Running the new command sets `minApprovals` and removes a global `minOtherApprovals`.
   Values are floored/clamped to 0..20, blanks/duplicates/non-strings ignored.
2. **Misconfiguration is visible**: issues (deprecated alias in use, clamped/invalid values, rule that asks for
   nothing, count below the named people, invalid per-repo entries, me named as required approver) are logged once and
   shown as one warning row "Merge-ready rule needs attention (n)" at the top of the tree; clicking opens the rule editor.
   The tooltip also says `No participant matches: X` when nobody on the PR matches a name still awaited.
3. **`bitbucketPr.mergeReady.rules`**: `{repo (glob), minApprovals?, requiredApprovers?, anyOf?}`, first match wins,
   else global. Omitted count/required inherit the global value. `anyOf` (at least one of these approved, counted in
   the total) WAS cheap and is built. An override asking for nothing (`minApprovals: 0`, nobody) turns merge-ready off
   (and its lookups) for those repos. User scope only, like the other rule settings.
4. **`bitbucket-pr.configureMergeRules`** ("Bitbucket PR: Configure Merge-Ready Rules"): QuickPick count (1-4 or
   typed 0..20), multi-select QuickPick of people seen on tracked PRs (display name + nickname; "from your settings"
   for names not seen; "Type a name..." with comma-separated InputBox), writes Global settings. In the command palette,
   the view title overflow menu, and a "change rule" link at the end of the PR tooltip (MarkdownString, escaped text,
   `enabledCommands` limited to this command). Per-repo rules are NOT in the guided flow: a button opens the setting.
5. **Notification**: one toast `PR #N <title> is ready to merge` with "Open in browser" / "Dismiss" (several PRs in
   one poll: one toast, "Show"/"Dismiss"). Transition-based, persisted per PR in `PrState.mergeReady` (the approver
   set at the last ready judgement; `[]` = armed), so it survives restarts and is not repeated for the same PR and
   approvals; it re-arms whenever the PR is judged not ready (changes requested, approvals reset, conflict, draft).
   Ready at first sight is baselined silently. Unknown data (failed refresh, unknown conflict) neither alerts nor
   re-arms. Gated by `bitbucketPr.mergeReady.notify` (default true) AND `notifications` being `all` or `prsOnly`.
   No Merge button, no write call anywhere.
6. **Tooltip**: `Rule: 2 approvals incl. Rikai.Thoan` (also with "and one of A, B"), then `Waiting for: Rikai.Thoan,
   1 more approval`, `Changes requested by ...`, `No participant matches: ...`, conflict/draft notes, the existing
   "Based on approvals and conflicts only" footer.

## Files

New: `src/api/mergeRule.ts` (rule types, glob match, resolution, wording), `src/api/people.ts`,
`src/config/mergeRules.ts` (parse/migrate/validate, picker model, self-required check), `src/poll/mergeReadyAlerts.ts`
(verdict + transition), `src/commands/mergeRules.ts`, `docs/design/merge-ready-rules.md`; tests
`test/unit/api/{mergeRule,people}.test.ts`, `test/unit/config/mergeRules.test.ts`, `test/unit/poll/mergeReadyAlerts.test.ts`.
Changed: `src/api/review.ts` (readiness against a rule; new fields), `src/api/identity.ts` (`matchesIdentifier` moved
here), `src/config/{settings,parse}.ts` (old `parseApproverIdentifiers`/`parseMinOtherApprovals` removed, they were
only used here), `src/poll/pollEngine.ts` (per-repo rule, `mergeRule` on snapshots, `trackMergeReady`,
`getKnownPeople`, `PollResult.mergeReady`), `src/poll/summary.ts` (toast text + gating), `src/state/{types,stateStore}.ts`
(mark; optional field, state version unchanged), `src/views/{prStatus,treeModel,prTreeProvider}.ts`, `src/controller.ts`,
`src/commands/index.ts`, `package.json`, `README.md`; tests `review`, `prStatus`, `treeModel`, `pollEngine`,
`stateStore`, `summary`, `manifest`, `parse`.

## Decisions and why

- Mark in `PrState` (not a new store): pruned with the PR after 14 days, versioned state still valid.
- Same-episode approver-set change does not re-toast (noise); the set is stored so changing that is one line.
- Verdict ignores unread comments (dot goes red, toast still fires) and follows the green condition otherwise.
- The toast ignores sidebar visibility (the existing summary toast hides when the view is visible); a green dot can
  be off-screen and the user asked to be notified.
- All rule settings are `scope: application`: a cloned repo's `.vscode/settings.json` cannot lower the bar or name approvers.
- Changing the rule so an already-judged-not-ready PR becomes ready toasts (real transition); a PR whose rule was
  previously off is baselined silently.
- Not built: "required approver not found anywhere" global notice (replaced by the per-PR "No participant matches"
  line, a global check would be noisy when the person simply has not been added), guided per-repo editing, badge mode.

## Verification (real runs, 2026-12-01, after the last edit)

- `npm run typecheck`: pass. `npm run lint`: pass, no output. `npm run compile`: pass (esbuild dist/extension.js 173.8 kB).
- `npm run format:check`: "All matched files use Prettier code style!". `npm test`: 31 files, 437 tests passed (was 27 / 368).
- `scripts/build-vsix.sh` not run. Nothing committed.

## Unverified

- Nothing ran in an Extension Host: the QuickPick/InputBox flow, the toast and its buttons, the MarkdownString tooltip
  link, the warning row click, `deprecationMessage` rendering and `inspect()`-based alias detection are untested
  (only their pure parts and the manifest are covered).
- Live Bitbucket payloads (participants incl. nickname/account_id, `mergeability/checks`) as in report 06. If nickname is
  absent the picker stores the display name, which the matcher accepts.
- The picker's people come from the in-memory cache of the current session (participants of looked-up PRs plus PR
  authors); right after startup it may be short. Not persisted.
- Two names for one person in `requiredApprovers` (e.g. nickname and display name) count as two required people.

## Requirement gaps for `ba`

- Q-67 ("another one approved") is superseded: total count including required approvers, optional `anyOf`, per-repo rules.
  US-081/US-082 and the settings table in 02 need updating (`minApprovals`, `rules`, `notify`, deprecated `minOtherApprovals`).
- US-087: the toast is built (Open in browser / Dismiss); Merge button remains Won't. Q-72 can be closed for the toast.
- Q-65: the default `["Rikai.Thoan"]` still embeds a personal name; should be `[]` before publishing.
- Confirm the toast policy: fires regardless of sidebar visibility, ignores unread comments, silenced by `notifications` = `commentsOnly`.

## Next steps

Smoke-test in an Extension Host (F5): run the command, approve a PR twice in the browser, refresh, expect one toast;
request changes and re-approve, expect a second. Then, if wanted: guided per-repo rules, persisted people cache.
