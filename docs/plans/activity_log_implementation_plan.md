# Activity Log — implementation plan

Status: **built** (section 12 says what was done differently and what is not covered). Sources: [design: Activity log](../design/pages/20-activity-log.md), [DATABASE.md §17](../DATABASE.md), [Settings plan](settings_implementation_plan.md), [Notifications plan](notifications_implementation_plan.md), and the code and dev database as of 2026-12-06.

## 1. What the module is for

The permanent record of who did what, when and from where. Auditors and administrators use it to answer "who changed this?", "who exported our data?", "did anyone sign in from somewhere odd?". Three promises make it worth having:

1. **Complete**: every change, sign-in, export, device action and setting change is in it.
2. **Unchangeable**: nobody (not even an administrator) can edit or delete an entry, and the page can prove it.
3. **Readable**: each line says in plain words what happened, and links to the thing it happened to.

## 2. Where we are

| Area | Today |
| --- | --- |
| Page `/activity` | [ActivityPage.tsx](../../apps/web/src/pages/activity/ActivityPage.tsx) is a **mock** (807 lines). It shows fixed `SAMPLE_LOGS` plus whatever the browser remembers in [ActivityContext.tsx](../../apps/web/src/context/ActivityContext.tsx). It never calls the server. The "Log checked · no gaps or edits" badge is a fixed label. |
| Web API | **None.** There is no `/api/activity` route. Permissions `activity.read` (Company Admin, Branch Manager, Finance) and `activity.export` (Company Admin) exist but guard nothing. |
| Stored rows | `app.activity_log` has **14,372 rows** (2026-12-03 to now), 168 distinct actions, 12 modules, 6 categories: data 4,849 · export 3,327 · device 3,247 · sign_in 1,673 · security 825 · settings 451. Written from about 80 places by hand-written `INSERT`s (`logMissing`, `logOps`, `logDevice`, `logUser`, `recordChange`, assets, auth, tags and others). Mostly test-run noise. |
| Chain | The insert trigger gives each company a gapless `seq` and a SHA-256 hash chain. Works. Tables are append-only. |
| Chain check | `app.verify_activity_log_chain()` exists, but **nothing calls it**. `activity_log_checks` has 3 rows, all from manual runs on 2026-12-03 covering seq 1–64. The docs say "nightly"; no job does it. The page's badge therefore cannot be true yet. |
| Check vs. retention | The check starts at seq 1 and expects no gaps. After retention moves old months to `archive`, it would report a false "gap". It also scans every row, which gets slow at millions of rows. |
| Branch | 6,853 of 14,372 rows have a `branch_id`. Every asset row has one. Company-level rows (sign-ins, settings, users) have none. |
| Entity link | 571 rows have no `entity_id`. Entity types in use: asset, report, user, device, location, transfer, disposal, export, enrolment_code, scan_session, import_batch, settings, audit_plan and others. No rule says which type opens which page. |
| Wording | `summary` is written by each module in plain words ("Bound RFID tag … on AST-205357 via CW-C66-036"). Good. The `action` codes (`tag.bound`, `settings.security`) are not meant for people. |
| Before → after | 626 rows carry it. No redaction code exists in the API. 60 `settings.security` rows match words like password/token; they look like policy names (minimum length), not secrets, but **nothing guarantees it** and the design promises sensitive fields are redacted. |
| Export | Table `exports` allows kind `activity_log`; none exist. Export machinery for reports and company data exists (`reports/exports.ts`, `company-export.ts`). Each export already writes an `export` row to the log. Export of the log itself does not exist. |
| Mock context | 13 web files call `recordActivity()` of the mock context (login, assets, masters, locations, tags, dashboard). Those calls feed only the mock list and do nothing real. The server already logs the real event in each case. |
| Dashboard | Dashboard "recent activity" already reads the real table (`routes/dashboard.ts`). |
| Retention | `app.apply_retention` (daily job) moves old months to `archive`; Settings sets months (default 84, min 12). Archived rows are not shown anywhere. |

## 3. Scope

| In | Not in |
| --- | --- |
| `GET /api/activity` with tabs, counts, filters, search, paging; detail with before → after | Editing, deleting, hiding or "annotating" entries (never) |
| Real integrity badge from the nightly check; "Check now" for administrators; history of checks | Sending the log to an external SIEM or syslog (question 5) |
| Export CSV / Excel / JSON with chain proof, for the chosen period; the export is logged and downloadable later | Searching archived months (question 4) |
| Every entry links to its record when the record still exists and the reader may open it | Real-time streaming of new entries (page refreshes on demand and every 60 s) |
| Plain-words labels for the 168 action codes; one place in code defines them | Rewriting every historical summary |
| One writer function for the whole API (replaces about 80 hand-written inserts) so branch, entity, redaction and IP are always handled the same | Logging reads (who opened which page); only changes, sign-ins and exports |
| Redaction of sensitive values, enforced at write time and again at read time | Changing the hash formula for old rows |
| Remove the mock `ActivityContext` and its 13 callers | |

## 4. Rules (what the module must do)

### 4.1 Who sees what
- `activity.read` is required for the page, the list, the detail and the checks. `activity.export` for export. Both enforced on the server.
- **Company Admin and Finance** see every row of the company.
- **Branch Manager** sees rows whose branch is one of their branches, **plus** rows by themselves (their own sign-ins). They do **not** see company-level rows (settings, users, roles, other people's sign-ins) because those have no branch. This is the safe default; question 2.
- A person without a branch scope who has the permission (custom role) is treated like Finance.
- The tab counts and the badge follow the same scope. A Branch Manager's badge says "Your branches" next to the company-wide check result, so they are not misled into thinking they verified only their part.

### 4.2 Tabs and filters
- Tabs: **All activity**, **Security** (categories `security` and `sign_in`), **Data changes** (categories `data`, `settings`, `device`). `export` appears under All and under Security, since "who took data out" is a security question. Counts come from the server for the current filters.
- Filters (all combine): search (text in summary, asset tag/ID, user name or email, IP, handheld name or serial), period (24 hours, 7 days, 30 days, 90 days, 12 months, custom from–to), user, module, branch, category, "Failed only" (sign-in failures and refused actions).
- Newest first, 50 per page, keyset paging on `(occurred_at, seq)` so it stays fast and does not skip rows while new ones arrive. Search over 14k rows is fine; for millions, a trigram index on `summary` is added (build step 2).
- Times show in the company timezone with the company date format, seconds included. The UTC time is in the detail.

### 4.3 What each line shows
- **When**, **Who** (person name and role; or "Handheld CW-C66-036"; or "API key <name>"; or "System" for jobs), **What happened** (summary; module chip), **From** (IP, or handheld, or "Server").
- Detail panel: event ID (the `seq`, shown as `EV-<seq>`), exact time, actor with link, module and the plain-words action, record with link, branch, request ID, IP and user agent, **Changes** as a before → after table (field label, old, new), integrity note (position in the chain and hash prefix), "Copy event link".
- A person or record that has since been deleted still shows the name stored at the time. The summary already holds it; links are simply omitted when the record is gone.

### 4.4 Links to records
One table in code maps `entity_type` to a web path (asset → `/assets/:id`, user → `/users`, device → `/devices/:id`, transfer, disposal, audit plan, scan session, location, report, export, import batch, settings section …). Unknown types and records the reader may not open (branch scope) show no link. Opening the link is checked by the target page's own permission, not by this page.

### 4.5 Integrity
- **Nightly job** `runActivityChainJob` verifies each company and writes one `activity_log_checks` row. It also runs 5 minutes after start so the badge is never empty.
- **Incremental**: verify from the last good check position forward, not from seq 1 each time. Record `from_seq`/`to_seq` of what was covered. A full re-verify of everything still in the live partitions runs weekly.
- **Retention-safe**: the checker starts at the first row it can see in the live tables and accepts that row's `prev_hash` as its anchor if the earlier rows are in `archive` (it looks them up there: the last archived row's hash must equal that `prev_hash`). New migration replaces `verify_activity_log_chain` with a version taking a start position and returning the same row shape.
- **Badge states**: green "Log checked · no gaps or edits" with the time of the last good check ("2 h ago"); amber "Not checked in 36 hours" (job stopped); red "Problem found: <gap | edited entry> at event EV-nnn". Red also creates a **critical notification** to Company Admins (new event `activity_chain_broken`, required, cannot be muted) and an email once mail exists.
- **Check now** button for Company Admin (activity.export holders): runs the check, throttled to once a minute. The result is logged.
- Detail "integrity note" is real: it states position and hash and whether the chain was good at the last check; it does not recompute per row in the browser.

### 4.6 Redaction and privacy
- **One list of sensitive keys** in code (`password`, `password_hash`, `totp`, `totp_secret`, `recovery_codes`, `token`, `secret`, `api_key`, `signing_secret`, `smtp_password`, `session`, `enrolment_code` value …). Matching is on the exact key name at any depth, not substring, so "minimum password length" is not wrongly hidden.
- Applied **when writing** (the single writer replaces the value with `"[hidden]"` before it enters the chain) and **when reading** (belt and braces, for any old row). A test fails the build if any stored row contains a value under a sensitive key.
- IP addresses and handheld IDs are shown to all readers, but can be left out of an export (the design's checkbox). Email addresses of users appear as stored.
- Sign-in failures log the attempted email only if it matches a real user; otherwise "unknown user" (avoids storing typos of passwords in the email box).

### 4.7 Export
- Window as in the design: period, format (CSV, Excel, JSON with chain proof), include before → after, include IPs and handheld IDs. Respects the reader's branch scope and the current filters (the window offers "use current filters").
- Created through the existing `exports` table (kind `activity_log`), generated by the existing export worker, downloadable from the same place as other exports, expiring like them. Limit 500,000 rows per export; above that, ask to narrow the period.
- **JSON with chain proof** contains the rows with `seq`, `prev_hash`, `hash`, the canonical string rule, the check result and a small verifier note, so a third party can re-check the chain without our system. For a branch-scoped export the proof states that rows outside the scope were left out and gives the hashes needed to skip them (hash of omitted ranges), so the chain still verifies.
- The export itself is logged **twice**: requested (who, filters, formats) and downloaded (who, when), as reports already do. Both appear in the log immediately. Throttle: 5 exports per hour per person.
- A very large export runs in the background; the page shows "Preparing…" then a download link; progress is in the notification bell ("Your activity export is ready", existing event reused).

### 4.8 Writing entries (single writer)
- New `lib/activity.ts` with `logActivity(client, auth|system, { category, module, action, entity: {type,id}, branchId?, summary, before?, after? })`. It fills company, actor (user, device or API key), IP, user agent and request ID from the request context, resolves `branch_id` from the entity when not given, applies redaction, and checks the action exists in the label table. `logMissing`, `logOps`, `logDevice`, `logUser`, `recordChange` become thin wrappers; the direct inserts in assets, auth, tags, imports, apiv1 and the engines are moved over one module at a time.
- An action code with no label fails a unit test, so the label list cannot go stale.
- Rows without `entity_id` where one makes sense (571 today) are fixed at their source; historical ones are left (cannot be changed).
- Logging failure **rolls back the action** (it is in the same transaction), as today. Nothing changes here.

### 4.9 Retention
- Unchanged: Settings › Data decides months; the daily job moves old months. This plan adds only: the integrity check survives it (4.5), the page says "Showing the last N months. Older entries are archived" using the setting, and an export of archived months is **not** offered (question 4).

## 5. Data

No new tables. Migrations:

- **0044_activity_log_live.sql**
  - Replace `verify_activity_log_chain(company, from_seq, anchor_hash)` (retention-safe, incremental) keeping the old name's behaviour as a wrapper.
  - Indexes: `(company_id, occurred_at DESC, seq DESC)`; `(company_id, category, occurred_at DESC)`; `(company_id, entity_type, entity_id)`; `(company_id, actor_user_id, occurred_at DESC)`; `(company_id, branch_id, occurred_at DESC)`; trigram on `summary` (extension `pg_trgm` is checked first). Created on the partitions as well as the parent so new months inherit them.
  - `activity_log_checks`: add `kind` (`nightly`, `weekly_full`, `manual`) and `duration_ms`.
  - Add `ip`/`user_agent` to the export column list if missing (check first).
  - Add event `activity_chain_broken` to `notification_events`.
- Existing RLS already isolates companies; `check:rls` must still pass.

## 6. API

| Route | Permission | Does |
| --- | --- | --- |
| `GET /api/activity` | activity.read | List with `tab`, `q`, `period`/`from`/`to`, `user`, `module`, `branch`, `category`, `failed`, `cursor`, `limit`. Returns rows, `nextCursor`, tab counts. |
| `GET /api/activity/filters` | activity.read | Users, modules and branches that actually appear (for the dropdowns), scoped. |
| `GET /api/activity/:id` | activity.read | One entry with changes, links, request ID, position in the chain. `:id` is the `seq`. 404 outside scope. |
| `GET /api/activity/integrity` | activity.read | Last check, last 10 checks, state (green/amber/red). |
| `POST /api/activity/integrity/check` | activity.export | Run a check now (throttled). |
| `POST /api/activity/export` | activity.export | Start an export (4.7). Returns the export id. |
| Existing exports routes | | List, status and download of `activity_log` exports. |

Every response is shaped by one `present()` function that applies redaction (4.6), labels (4.8) and links (4.4), so the web page never sees raw codes or hidden values.

## 7. Web

- **ActivityPage** rebuilt on the live API using the shared pieces (`useLoad`, `TableCard`, `Pill`, `Tabs`, `Pager`, `ModalWindow`). Keeps the design's layout, strings and tab names. Filters live in the URL query so a filtered view can be shared or bookmarked (`/activity?module=assets&user=…`).
- Detail as a side panel (existing design); keyboard: arrow keys move, Esc closes. Before → after table with changed fields highlighted and long values truncated with "Show more".
- Integrity badge with the three states; clicking it opens a small window with the last checks and "Check now".
- Export window per design, with "use current filters", status and download link.
- **Deep links** from other pages: asset detail "History" tab, Users, Devices and Settings history link to `/activity?entity=asset:<id>` (filter by record). The asset detail page already has a history list; it is left alone unless it is a mock (checked in build step 4).
- Retire `ActivityContext` and every `recordActivity()` call; delete the mock data. The 13 callers need only the call removed because the server logs the real event.
- Empty states: "No activity in this period"; error with retry; slow-response skeleton.
- Accessibility: table with proper headers, live region for counts, labelled filters, the badge has text not just colour.

## 8. Build order

1. **Writer and labels**: `lib/activity.ts`, label and link tables, redaction, unit tests; convert `logMissing/logOps/logDevice/logUser/recordChange` to use it.
2. **Migration 0044** and the retention-safe checker; `runActivityChainJob` (nightly + weekly + 5-minute start run); `activity_chain_broken` event.
3. **Read API**: list, filters, detail, integrity; scope rules; tests.
4. **Move remaining direct inserts** (assets, auth, tags, imports, apiv1, audits, engines) to the writer, one module at a time, running that module's tests after each.
5. **Export**: route, worker, JSON proof, double logging, throttle.
6. **Web page**, URL filters, detail, badge, export window; retire the mock context and callers.
7. **Docs**: DATABASE.md §17, a short "How to verify an export" note, this plan's section 12.
8. **Full verification**: API suite, Playwright, `check:rls`, type-check.

## 9. Tests

API (new `tests/activity.test.ts`):
- Scope: Company Admin and Finance see everything; Branch Manager sees only their branches and own rows; a role without `activity.read` gets 403; cross-company 404.
- Filters and search each narrow correctly; paging with new rows arriving mid-way neither repeats nor skips.
- Counts per tab equal list totals under the same filters.
- Detail: before → after present, redacted keys hidden, link present for existing record and absent for a deleted one or out-of-scope branch.
- Redaction: writing a row with `password` and `totp_secret` stores `[hidden]`; a scan of the whole table finds no sensitive value; "minimum password length" is **not** hidden.
- Append-only: UPDATE and DELETE are refused (as the database role the API uses).
- Integrity: clean log → green; tamper a row with a superuser connection in a scratch company → red with the right event number and a critical notification; remove a row → "gap"; archive a month → still green (retention-safe); incremental check covers only new rows.
- Export: CSV, Excel and JSON; the JSON chain proof verifies with an independent script in the test; branch-scoped export verifies; excluding IPs removes them; both log entries appear; throttle; over-limit refusal.
- Writer: every action code used in the code base has a label (scans source); a failed log insert rolls back the action.

Web (Playwright `23-activity.spec.ts`): load shows live rows; tabs and counts; each filter; search by an asset ID; detail panel; link opens the asset; export window produces a file (CSV); badge green; Branch Manager sees fewer rows and no settings rows; no console errors; axe passes on the page and the export window.

Existing suites must still pass; no test depends on `ActivityContext`.

## 10. Honest limits (expected to remain after the build)

- **Old rows keep old wording.** Summaries written before this work stay as they are; only new rows follow the single writer. About 570 older rows have no linked record.
- **Dev data is mostly test noise** (14k rows in 3 days), so the page will look busy; real volumes and the speed of the check at millions of rows are not measured, only designed for (incremental check, indexes, keyset paging).
- **Archived months are not searchable or exportable** from the page.
- **Tamper evidence, not tamper proof.** Someone with full database access could rewrite the whole chain from some point; the check would then pass. Defences: the nightly check results are in the same database (so also rewritable), so exporting the chain head hash regularly to somewhere outside (email to the company, or a log service) is the real protection. Only the in-app part is built (question 5).
- Reads of the log (who looked) are not recorded; exports are.
- Not tested against millions of rows or a second server; the export runs in the API process like the other exports.
- Times use the company format but not each person's own timezone.
- The branch-scoped export proof is verified only by our own script, not an outside tool.

## 11. Questions, with recommendations

| # | Question | Recommendation |
| --- | --- | --- |
| 1 | Who may read the log? | As the permissions are seeded: Company Admin, Finance, Branch Manager (own branches). Export only Company Admin. |
| 2 | Should a Branch Manager see company-level rows (settings, users, sign-ins of others)? | **No.** They see their branches' rows and their own sign-ins. Safer, and matches "branch scope everywhere" elsewhere. |
| 3 | Should the Security tab include exports? | **Yes**, under All and Security. |
| 4 | Show or export archived months? | **No** for now; state the retention window on the page. Restore from archive is a separate, rare job. |
| 5 | Send a copy outside (daily head-hash email, or SIEM/syslog)? | Build the **daily head-hash notification to Company Admins** only (cheap, uses notifications and mail). SIEM later through webhooks if asked. |
| 6 | Redact by exact key name, hidden at write and read? | **Yes.** |
| 7 | Keep "Check now" for admins? | **Yes**, throttled to once a minute. |
| 8 | Move all ~80 inserts to one writer now? | **Yes**, module by module with each module's tests; it is the only way the wording, branch and redaction become consistent. |
| 9 | Export row limit 500,000, five per hour per person? | **Yes.** |
| 10 | Clean the dev log of test noise before building? | **No.** The log is append-only by design; leave it and use filters. |
| 11 | Commit the finished Users, Settings and Notifications work first? | **Yes, commit it before this module is built**, so this work lands as its own change. Not done without your word. |

## 12. Build notes

Built on 2026-12-06 with the recommendations in section 11.

**What exists now**
- Migrations **0044** (redaction and branch triggers, retention-safe checker, indexes, `activity_chain_broken` event) and **0045** (end-of-chain check no longer trips on an entry written while the check runs).
- API: [lib/activity.ts](../../apps/api/src/lib/activity.ts) (labels for 168 actions, links, redaction, scope, one writer `logActivity`), [lib/activity-integrity.ts](../../apps/api/src/lib/activity-integrity.ts), [lib/activity-export.ts](../../apps/api/src/lib/activity-export.ts), [routes/activity.ts](../../apps/api/src/routes/activity.ts), and `runActivityChainJob` in [jobs.ts](../../apps/api/src/jobs.ts) (5 minutes after start, then daily; full once a week).
- Web: [ActivityPage.tsx](../../apps/web/src/pages/activity/ActivityPage.tsx) on live data, with filters in the address bar, the integrity window and the export window. The mock `ActivityContext` and every `recordActivity()` call (12 files) are gone.
- Standalone checker for JSON exports: [scripts/verify-activity-export.mjs](../../apps/api/scripts/verify-activity-export.mjs) (Node only, no help from our system).
- Tests: `tests/activity.test.ts` (8) and `20-activity.spec.ts` (5).

**Done differently from the plan**
- **Not all 55 direct inserts were moved to the writer.** The five shared writers (`logMissing`, `logOps`, `logDevice`, `logUser`, `recordChange`) now call `logActivity`. The other direct inserts in assets, auth, tags, imports, locations, masters, reports, the API v1 route and the handheld routes were left as they are. Instead of moving them, hiding of secrets and filling of the branch moved **into the database** (trigger `trg_activity_log_0_prepare`), so every insert is covered, old code and new. The remaining inserts still write their own wording and do not set a request ID.
- **No "export ready" notification.** The export window shows progress and a download button instead; only failure is shown there (no new event was added for success).
- **Branch-scoped export proof is built but cannot be reached by the standard roles**, because only Company Admin may export. A custom role with `activity.export` and a branch scope would get a file with the omitted stretches skipped; the checker reports them. This path has no test.
- **Search** uses `ILIKE` on the summary, action, IP, person and handheld. The trigram index is in place, but the speed at millions of rows was not measured.
- **Daily head-hash email (question 5)** is not built. The page and the notification cover a broken chain, but there is no copy kept outside the database.

**What the tests prove**
- Scope (Company Admin and Finance everything; Branch Manager his branches and himself; no permission, no access; another branch cannot be asked for).
- Filters, tab counts and keyset paging with entries arriving between pages.
- Before → after, secrets hidden when written, a policy name (minimum password length) not hidden, links only for records that exist.
- No edit or delete (as the database role the API uses); every action in the table has a plain-words name.
- Integrity: clean log is green; a changed entry is found with its number, turns the badge red and sends one notification; a removed entry is found as a gap; both are put back and the log is green again; a check from the middle of the chain; the entry before the first live one found in a stand-in archive table.
- Export: CSV (no IPs when not asked), Excel, JSON; the JSON passes the standalone checker, and the same file with one word changed fails it; requesting and downloading are both logged; nobody else can fetch it; five an hour.
- Browser: live list with real counts, tabs, search, filters, details and record link, integrity window, export and download, accessibility and no sideways scroll.

**Not covered**
- Real volumes: the dev log is 14,000 entries of test noise. Counting for the tab numbers is a full count under the filters and will need a cheaper estimate at millions.
- The over-limit refusal (500,000 entries) is not tested; the limit is in the code.
- The archived-month case is simulated with a stand-in table, not with a real `apply_retention` run.
- Entries made before this work keep their old wording, and 571 have no linked record.
- JSON exports hold the raw before and after text (needed for the hash), so an old entry that was written before hiding existed would show whatever it holds. The scan found none.
- Times show in the person's browser time zone, not the company's.
