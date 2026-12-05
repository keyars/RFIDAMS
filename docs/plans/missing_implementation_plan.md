# Missing assets: implementation plan

Status: built on 5 December 2026 with the recommended decisions. Known gaps: alerts are in-app only (no email), no evidence file uploads, and recovery on transfer receipt waits for Operations.

Sources: `docs/design/pages/14-missing.md` and its screenshots, `docs/DATABASE.md` §9, §10.8–10.10 and §16, migrations 0008, 0009 and 0016, the live Audits code, and the development database.

## 1. What the module is for

Work each missing asset until it is **found**, **watched** or **written off**.

```
Audit approved with "Mark missing"
        │
        ▼
   OPEN CASE ──► Re-audit location ──► found by the count ──┐
        │                                                    │
        ├──► Add to watchlist ──► any handheld reads it ─────┤
        │                                                    ▼
        │                      any other handheld read ──► RECOVERED
        │
        └──► Request write-off ──► Branch Manager ──► Finance ──► WRITTEN OFF
                      │
                      └── rejected or cancelled ──► back to OPEN CASE
```

The web admin plans, reviews and approves. Handhelds do all the reading.

### Business rules

| # | Rule |
|---|---|
| R1 | One open case per asset (already enforced by a unique index). |
| R2 | A case opens only through an approved audit. Asset edit, bulk update and import must not set or clear the `missing` status by hand. |
| R3 | Any handheld read of a missing asset recovers it, whatever the handheld was doing. |
| R4 | A read older than the case's `missing_since` (late offline upload) never recovers it. |
| R5 | Recovery restores the status the asset had before, and records where, how, when, who and which handheld. It does not move the asset's registered location. |
| R6 | "How" is Watchlist if the asset is on an active watchlist, otherwise Audit or Find. |
| R7 | A recovery cancels that asset's part of a pending write-off. A request with no assets left is cancelled. |
| R8 | Nobody approves their own request, and one person cannot decide two steps of the same request. |
| R9 | Book value is copied onto the case and the request, so later changes do not alter history. |
| R10 | Users see and act only inside their branches. Handheld reads are matched across all branches. |
| R11 | Every change writes asset history and the activity log. |

### Status shown in the Workbench

Worked out from live data, first match wins:

1. **Write-off requested**: the case is on a pending request.
2. **Re-audit planned**: an open re-audit task is linked to the case.
3. **On watchlist**: an active watchlist contains the asset or matches it.
4. **Investigating**: none of the above.

## 2. Where we are

| Area | State |
|---|---|
| Web page (`MissingPage.tsx`, 1,184 lines) | All four tabs and both windows exist, with hard-coded data. |
| API | No `/api/missing` routes. |
| Tables | `missing_cases`, `watchlists`, `watchlist_hits`, `disposals`, `approvals`, `approval_rules` exist. The last four are empty (hits, disposals, approvals, rules). |
| Opening cases | Works: audit approval creates them. |
| Recovery | Only at audit approval. No other handheld read recovers anything. |
| Lookup lists | `missing_reason` and `write_off_reason` exist and are listed in Masters. |
| Permissions | `missing.read`, `missing.manage`, `writeoff.request`, `writeoff.approve` are seeded. |
| Development data | 1,297 open cases: 798 missing, 368 watching, 131 write-off requested. |

### Problems to fix as part of this work

1. `companies.settings` has `audit.found_from_lost_auto_recover`, but the API never reads it.
2. Audit approval sets `status = 'missing'` without setting `assets.missing_since` (28 open cases have none), and recovery does not clear it.
3. Recovery always sets `in_use`, even if the asset was in store or checked out.
4. The asset form and API accept `missing` as a status, which creates a missing asset with no case (breaks R2).
5. From reading the code (not yet tested): handheld audit reads look assets up within the counter's branch scope, so an asset from another branch would be recorded as an **unknown tag**. This breaks R3 and R10.
6. The sidebar badge falls back to a hard-coded "1,284" when a page passes no live stats.
7. Seeded data is inconsistent: 131 cases say "write-off requested" with no request, and 366 say "watching" but are in no fixed list.
8. Only Dubai HQ has a Branch Manager with a branch scope recorded, so other branches have no step 1 approver in development.
9. **Branch Manager has no `writeoff.approve` permission**, yet the design's chain is You → Branch Manager → Finance.

## 3. What "dynamic" means here

Nothing on the page is typed into the code. Each item below comes from the database.

| Item | Source | Changed by |
|---|---|---|
| Counts, KPIs, tables, branch bars, hits | Live queries | Real activity |
| Missing and write-off reasons | `lookup_values` | Masters (existing) |
| Branches, categories, custom fields in filters | `branches`, `categories`, `custom_field_defs` | Masters and Locations |
| Handheld counts | `devices` | Device enrolment |
| Age buckets, suggested waiting days, default watch period, refresh interval | `companies.settings.missing` (new) | Missing rules window |
| Approval chain and value thresholds | `approval_rules` (seeded) | Missing rules window |
| Who is notified | `notification_rules` and each watchlist | Watchlist window |
| Request numbers | `numbering_rules` | Numbering settings |
| Currency and time zone | `companies` | Company settings |

Proposed settings:

```json
"missing": {
  "age_bucket_days": [7, 30, 90],
  "writeoff_suggest_after_days": 30,
  "default_watch_days": 30,
  "hit_dedupe_minutes": 10,
  "live_refresh_seconds": 15
}
```

The Dashboard widget and the Assets `missingAge` filter currently repeat the 7/30/90 limits in code. All three will use the one setting.

**Addition to the design:** a small **Missing rules** window (users with settings permission) to edit the settings and the approval chain. Without it, those two would be dynamic but editable only in the database.

## 4. Flows

### 4.1 Workbench

- KPIs: missing now, book value, over the last bucket, recovered this month (and how many through watchlists).
- Age chips, branch filter, search, sort, server-side paging.
- Bulk actions on selected rows: **Add to watchlist**, **Re-audit location**, **Request write-off**.
- Side panels: latest watchlist hits (refreshed on a timer) and missing by branch.
- Additions: set the missing reason; **Mark recovered** by hand with a required note.

### 4.2 Re-audit location

Group the selected cases by last seen location, create one audit task per location (skip any that already has an open one), link each case to its task, and let the user pick due date and assignee. The task appears in Audits and on the handheld.

### 4.3 Watchlists

- **Fixed list**: the selected assets. **Filter**: every missing asset matching the rules, worked out at read time.
- Filter fields: branch, location, category, sub-category, manufacturer, book value range, days missing, custom fields.
- Options: push to which branches, stop after, who to alert (named users and/or the location's Branch Manager).
- Card shows: assets, handhelds, found, active or expired. Expiry is worked out from the date, so no background job is needed.
- Edit and stop an existing list.
- The existing "Audit follow-up" list can hold assets that are not missing; their reads are logged as hits with nothing to recover.

### 4.4 Handheld read (the centre of the module)

One server function, `recordSightings`, used by every handheld path (audit reads, tag actions, find/look-up):

1. Match each EPC to an asset, **across all branches**.
2. Update last seen time, location and device.
3. If it is on an active watchlist for that handheld's branch, add a hit (at most one per asset, list and handheld within the dedupe window).
4. If it has an open case and the read is newer than `missing_since`, recover it (R5–R7).
5. Write history and notifications.
6. Return a quiet note for the handheld: "watchlist item found", or "written-off asset seen".

### 4.5 Write-off

1. Select cases. The window lists them with days missing, warns if any are younger than the suggested days or have a re-audit planned, and takes reason and evidence notes.
2. One request per branch; a mixed selection is split and the window says so.
3. The server creates the `disposals` row (method `write_off`) and one `approvals` row per step of the matching rule.
4. Approvers act from the Write-offs tab, in order. Rejection needs a comment and returns the cases to open.
5. Final approval, in one transaction: asset becomes `disposed` with `disposed_at`, case becomes `written_off`, request `completed`, history and log written. The tag stays on record so a later read can be recognised.

### 4.6 Recovered and Write-offs tabs, Export

Recovered: asset, found at, how, days missing, when and handheld, with a date range. Write-offs: request, assets, value, approval chips, status, with a detail view. Export: CSV of the current tab and filters; value columns only with `asset.view_financial`; each export logged.

## 5. API

| Endpoint | Purpose | Permission |
|---|---|---|
| `GET /api/missing/summary` | Tab counts, KPIs, buckets, branch bars, latest hits | `missing.read` |
| `GET /api/missing/options` | Reasons, branches, handheld counts, recipients, chain, settings | `missing.read` |
| `GET /api/missing/cases` | Workbench list | `missing.read` |
| `PATCH /api/missing/cases/:id` | Set reason | `missing.manage` |
| `POST /api/missing/cases/re-audit` | Create re-audit tasks | `missing.manage` |
| `POST /api/missing/cases/recover` | Manual recovery with note | `missing.manage` |
| `GET /api/missing/recovered` | Recovered tab | `missing.read` |
| `GET` / `POST` / `PUT /api/missing/watchlists`, `POST …/preview`, `POST …/:id/stop` | Watchlists | read / `missing.manage` |
| `GET /api/missing/writeoffs`, `GET …/:id` | Write-offs tab | `missing.read` |
| `POST /api/missing/writeoffs` | Request | `writeoff.request` |
| `POST /api/missing/writeoffs/:id/decision` | Approve or reject a step | `writeoff.approve` |
| `POST /api/missing/writeoffs/:id/cancel` | Requester cancels | `writeoff.request` |
| `GET /api/missing/export` | CSV | `missing.read` |
| `PUT /api/missing/rules` | Settings and approval chain | settings permission |
| `GET /api/shell/stats` | Sidebar badge and handheld status on every page | signed in |
| `GET /api/handheld/watchlist` | EPCs this handheld should watch for | handheld |
| `POST /api/handheld/sightings` | Reads from find, look-up or move | handheld |

Bulk actions accept case IDs and check that every one is open and in the user's scope; if any is not, nothing changes. Row locks stop two people writing off or recovering the same case at once.

**Branch scope:** case queries join `assets`, whose database policy already filters by branch. `watchlists` and `disposals` have only company-level policies, so the API checks their branches.

## 6. Database changes

New migrations only (0021 is applied and must not be edited).

**0022**

- `missing_cases`: `previous_status`, `reaudit_task_id`, `recovery_note`.
- `watchlists`: `alert_branch_manager boolean`.
- `watchlist_hits`: `session_id`, `source`, `marked_recovered`; indexes on `(watchlist_id, asset_id)` and `(asset_id, seen_at)`.
- `disposals`: `branch_id`.
- `id_kind`: add `write_off`.
- Seed per company: `settings.missing`, the write-off approval rule, `writeoff.approve` for Branch Manager (own branches). Also update `seed_company_defaults`.

**0023** (separate because a new enum value cannot be used in the transaction that adds it)

- Numbering rule `WO-{seq:4}`.
- Data repair: fill missing `assets.missing_since`; reset "write-off requested" cases with no request, and "watching" cases, to `missing`; convert watchlist filters from codes to IDs.

Also update `docs/DATABASE.md`.

## 7. Files

| New | Changed |
|---|---|
| `apps/api/src/lib/missing-engine.ts` (sightings, recovery, status, write-off) | `audit-engine.ts` (use shared recovery, set `missing_since`) |
| `apps/api/src/lib/approvals.ts` (reusable by Operations disposals) | `handheld-audits.ts`, `handheld-tags.ts` (call `recordSightings`) |
| `apps/api/src/routes/missing.ts`, `handheld-sightings.ts` | `assets.ts`, `asset-imports.ts` (block manual `missing`) |
| `apps/web/src/pages/missing/` split into API client, tabs and windows | `dashboard.ts` (shared buckets), `Sidebar.tsx`, `AssetFormPage.tsx` |
| `apps/api/tests/missing.test.ts` | `14-missing.spec.ts` (rewritten for live data) |

## 8. Build order

Each phase ends with its tests passing.

| Phase | Content | Done when |
|---|---|---|
| 0 | Commit the Audits work | Clean working tree |
| 1 | Migrations, recovery engine, fixes 1–5 | A handheld read from any branch recovers a case |
| 2 | Read APIs, Workbench and Recovered tabs, live badge | No sample data on those tabs |
| 3 | Re-audit, manual recovery, export | Task visible in Audits and on the handheld API |
| 4 | Watchlists, hits, handheld endpoints | A read creates a hit and recovers |
| 5 | Write-offs and approvals | Two different approvers dispose an asset |
| 6 | Missing rules window, Dashboard and Assets alignment, docs, full test run | Changing a bucket changes all three screens |

## 9. Verification

- **API tests:** read recovers across branches; old offline read does not; previous status restored; duplicate reads make one hit; filter watchlist updates itself; self-approval and two-step approval rejected; recovery cancels a pending write-off; branch-limited user blocked; value hidden without permission; manual `missing` blocked.
- **Browser tests:** all tabs and windows on live data, request-to-approval with two users, accessibility and overflow checks. The screenshot comparisons against sample numbers will be replaced.
- **Test data:** tests create their own assets and do not assert company-wide totals.

## 10. Not in this release

- Evidence file uploads (no file storage exists yet): notes only.
- Sending email: in-app notifications only.
- Transfer-receive recovery: comes with Operations.
- Handheld app screens (not in this repository). Users who sign in only on handhelds still cannot sign in.
- Live push: the page refreshes on a timer.

## 11. Questions to confirm

| # | Question | Recommendation |
|---|---|---|
| Q1 | Recover as soon as a handheld reads the tag, or wait for audit approval? | Immediately, as the design says; the existing setting can switch audit reads back to waiting. |
| Q2 | Give Branch Manager approval rights for own branches? | Yes. A Company Admin may stand in where a branch has no manager. |
| Q3 | Number requests `WO-0001` or reuse `DSP-0001`? | `WO-`, as in the design. |
| Q4 | May the data repair reset the 131 and 366 seeded statuses? | Yes, then create a few real sample requests and lists. |
| Q5 | May approvers without `asset.view_financial` see a request's value? | Yes, on write-off screens only; they cannot approve blind. |
| Q6 | Allow manual "Mark recovered" on the web? | Yes, with a required note. |
| Q7 | When a written-off asset is read again? | Flag it; do not reinstate automatically. |
| Q8 | Add the Missing rules window now? | Yes. |
