# Reports module — implementation plan

Status: **built (2026-12-05), not committed**. All 28 reports, export, print, download, saved views and schedules work. **Open:** the §7 speed targets are met or close at 105k assets but missed at 1.2 million (see the end of §7); the summary tables planned for that case are not built. Sources: [design page](../design/pages/16-reports.md), the `17-reports*` screenshots, [DATABASE.md §14](../DATABASE.md), and the dev database (measured 2026-12-05).

## 1. What the module is for

One place to answer "what do we have, where is it, what is wrong, and what is it worth", for the branches and values the signed-in person is allowed to see. Every report runs on live data and can be viewed, filtered, printed, exported, saved and scheduled.

## 2. Where we are

| Area | Today |
| --- | --- |
| Screen | [ReportsPage.tsx](../../apps/web/src/pages/reports/ReportsPage.tsx) is entirely hard-coded. Every report opens the same sample audit chart. Export and Schedule only show a message. |
| API | No `/api/reports/*` routes. |
| Catalogue | The design lists **28** reports. `report_definitions` holds **16** with different keys. |
| Tables | `saved_reports`, `report_schedules` (empty) and `exports` exist. Existing export rows have no stored file. |
| Excel | No XLSX library installed. |
| Background jobs | No queue (no pg-boss). One hourly in-process job in [jobs.ts](../../apps/api/src/jobs.ts). |
| Email | The app has no mail sender. |
| Branch security | Row-level branch rules cover only assets, locations, audit tasks and scan sessions. Transfers, check-outs, maintenance, disposals, missing cases, history and devices are filtered by company only, so **every report query must apply the branch filter itself**. |

Data gaps in the dev database (105,698 assets). The reports will be correct but empty or thin here until the data exists:

| Data | State | Effect |
| --- | --- | --- |
| Depreciation runs and entries | 0 rows | Depreciation schedule has to be calculated, not read |
| AMC end dates, asset documents | 0 | Warranty report shows warranty only |
| Handheld sync batches and telemetry | 0 | Handheld report shows devices and scan sessions; sync columns show "No sync yet" |
| Employee clearances | 0 | Calculated from open check-outs and custody |
| Transfers 5, disposals 15, movements 73 | Small | Add sample rows for development |

## 3. How a report works

Each report is one server module with a fixed shape. There is no free-form query builder and no SQL from the browser.

```
definition: key, group, title, view type, permissions, filters (typed), columns (typed)
summary()  → KPI tiles + chart series + totals
rows()     → one page of rows (keyset paging, whitelisted sort)
stream()   → all rows, for export
```

The screen, CSV, Excel, PDF, print view and saved reports all read the same definition and the same query, so their numbers cannot disagree. Adding a report later means one new module and one catalogue row.

### Three presentation styles

| Style | Layout | Used for |
| --- | --- | --- |
| **Graph** | Filter chips → KPI tiles → chart → summary table with total row → drill-down to rows | Comparisons and trends |
| **List** | Filter chips → count and totals → paged, sortable table; each row links to its record | Registers and worklists |
| **Detail** | Pick one subject (asset, audit, employee) → header card → sections and timeline | Single-record accounts |

Charts are our own SVG components (grouped bar, stacked bar, horizontal bar, line, donut), with no chart library. Each has a legend, value labels or tooltips, and a table of the same numbers for screen readers.

## 4. The 28 reports

`value` marks money columns that are removed for people without `asset.view_financial`.

### Register — needs `asset.read`

| Report | Style | Result | Own filters |
| --- | --- | --- | --- |
| Asset register | List | Code, name, category, branch, location, custodian, status, condition, tag state, cost *value*, book value *value* | Status, condition, tag state |
| Assets by location | Graph (horizontal bar) | Assets per branch, drill into location tree: count, tagged %, missing, value *value* | Location level |
| Assets by category | Graph (donut + table) | Per category and sub-category: count, share, value *value* | Status |
| Assets by custodian | List | Per employee: assets held, open check-outs, overdue, value *value*; row opens their assets | Department, employee |
| Asset history | Detail | One asset: current state, then every event (tags, audits, moves, operations) with who and when | Asset, period, event type |

### Tagging — needs `tag.read`

| Report | Style | Result | Own filters |
| --- | --- | --- | --- |
| Tagging progress | Graph (stacked bar) | Per branch: assets, tagged, not tagged, % | Category |
| Untagged assets | List | Assets with no active tag: code, name, location, category, added on | Location, added since |
| Tag replacements | List | Asset, old EPC, new EPC, reason, who, when | Period, reason |
| Voided and unapplied labels | Graph (stacked bar + list) | Per print batch: printed, applied, voided, still unapplied | Period, batch status |

### Audits — needs `audit.read`

| Report | Style | Result | Own filters |
| --- | --- | --- | --- |
| Audit coverage and accuracy by branch | Graph (grouped bar, as designed) | Locations audited, coverage %, expected, found %, missing value *value*, "All branches" row | Period, plan, category |
| Audit detail | Detail | One approved session: counts, every result with action and review decision | Audit task, result type |
| Audit comparison | Graph (grouped bar + change list) | Two periods side by side per branch, plus assets whose result changed | Period A, period B |
| Counter productivity | Graph (bar + table) | Per counter: sessions, tags read, hours, assets per hour, rejected audits | Period, device |

### Missing — needs `missing.read`

| Report | Style | Result | Own filters |
| --- | --- | --- | --- |
| Missing assets with aging | Graph (aging bars + list) | Age buckets as on the Dashboard; asset, last seen, days missing, value *value* | Age, minimum value |
| Recovered assets | Graph (line by month + list) | Recovered when, where, how, days it was missing | Period, method |
| Write-off register | List | Request, asset, reason, requested by, approvals, status, value *value* | Period, status |

### Movements — needs `operation.read`

| Report | Style | Result | Own filters |
| --- | --- | --- | --- |
| Transfers and in transit | List | Transfer, from, to, status, items, discrepancies, days in transit | Period, status, direction |
| Location moves | List | Asset, from, to, reason, source, who, when | Period, location |
| Check-outs and overdue | List | Check-out, asset, employee, out, due, days overdue | Overdue only, employee |
| Employee clearance | Detail | One employee: open check-outs, assets in custody, clearance status | Employee |

### Maintenance — needs `operation.read`

| Report | Style | Result | Own filters |
| --- | --- | --- | --- |
| Due and overdue maintenance | List | Asset, kind, due date, last done, days overdue, vendor | Window (overdue, 7, 30, 90 days) |
| Service cost | Graph (line by month + bar by category) | Jobs and cost *value* by month, category, vendor | Period, vendor, kind |
| Warranty and certificate expiry | List | Asset, what expires, date, days left | Window, type |

### Finance — needs `asset.view_financial`

| Report | Style | Result | Own filters |
| --- | --- | --- | --- |
| Depreciation schedule | Graph (line + table) | Opening, depreciation, closing by month and category | Financial year, category |
| Book value by GL | Graph (horizontal bar) | Per GL account: assets, cost, accumulated depreciation, book value | Cost centre |
| Additions and disposals | Graph (grouped bar + list) | By month: added count and cost, disposed count, book value, sale value, gain or loss | Financial year |

### System

| Report | Style | Permission | Result | Own filters |
| --- | --- | --- | --- | --- |
| Handheld usage and sync | Graph (bar + table) | `device.read` | Per device: sessions, tags read, last seen, last sync, pending uploads, battery, app version | Period |
| User activity | List | `activity.read` | When, who, module, action, summary. No IP addresses or before/after values | Period, user, module |

Every report also has the common **Branch** filter (defaulting to the top-bar branch) and, where it makes sense, **Period**.

### Definitions that need to be fixed in code

| Term | Meaning |
| --- | --- |
| Locations audited | Locations with at least one approved audit session finished in the period |
| Coverage % | Audited locations ÷ locations holding active assets |
| Found % | Found ÷ expected, using the latest approved session per location |
| Missing value | Book value of assets recorded missing in those sessions |
| Active asset | `is_active` and not disposed; the register can include inactive on request |
| Period | Company time zone; financial year starts on `companies.fiscal_year_start_month` |
| Totals | Calculated over all matching rows, never just the page shown |

These must match the Dashboard, Audits and Missing screens; tests compare them.

## 5. Export, print, download

| Action | Behaviour |
| --- | --- |
| **Export → CSV** | UTF-8 with BOM, one header row and data rows only, formula guard via [csv.ts](../../apps/api/src/lib/csv.ts) |
| **Export → Excel** | Summary sheet, detail sheet, "About" sheet (filters, branch scope, who, when). Text is written as text, never as a formula. Splits sheets above 1,000,000 rows |
| **Export → PDF** | Landscape A4, company header, filters, KPI tiles, vector chart, table with repeated headings, page numbers, "generated by". Detail rows capped at 2,000 with a note to use Excel or CSV |
| **Print** | New **Print** button: a print layout of the current result (no sidebar or buttons), up to 2,000 rows. If more, it says so and offers PDF or CSV |
| **Download** | From Reports › Exports: single-use link valid 5 minutes; every download logged |
| **Small or large** | Up to 5,000 rows: built at once and downloaded. Larger: queued, shown with progress in Exports and the jobs tray, notification when ready |
| **Keep** | 7 days, then the file is deleted and the card shows Expired |

Background exports use the existing `exports` table as the queue (`FOR UPDATE SKIP LOCKED`), so no new service is needed. Rows are read with a database cursor and written straight to disk, so memory stays flat. One running export per person and two per server; failed or interrupted jobs are marked Failed with **Retry**.

## 6. Saved and scheduled

- **Save view** stores name and filters. It is private unless shared with roles. Sharing never widens anyone's access.
- **Edit schedule** covers daily, weekly, monthly and quarterly, time in the company time zone, period (previous day/week/month/quarter, month to date), format, and recipients (users or roles only).
- The scheduler checks every few minutes, and an advisory lock stops double sending.
- **Each recipient gets their own export**, built with their own branches and permissions at run time. A recipient who lost access gets nothing, and the run notes it.
- Delivery is an **in-app notification with a sign-in link**. Email delivery is added when mail settings exist (question Q3).
- Pause, resume, delete; "Last sent" and last error are shown.

## 7. Speed

Measured on the dev database:

| Query | Time |
| --- | --- |
| Group 105k assets by branch, category, status (all branches) | 70–290 ms |
| Same, as a branch-limited user | about 560 ms (scans the whole table) |
| First 100 rows by code | 5–80 ms |
| Every asset row (export) | 1.6 s |

**Targets** (95th percentile, 105k assets), enforced by a timing test:

| Action | Target |
| --- | --- |
| Catalogue | < 200 ms |
| Report summary and chart | < 800 ms |
| Next page of rows, filter or sort change | < 400 ms |
| Export of up to 5,000 rows | < 5 s |
| Full 105k-row CSV / Excel in background | < 30 s / < 90 s |

How:

1. Summary and rows are separate requests, so tiles appear without waiting for the table.
2. Keyset paging (100 rows) and no `OFFSET`; totals come from the summary query.
3. Add an explicit `branch_id` condition on top of row security so branch-limited users hit an index.
4. New indexes only where a measured query needs them (candidates: assets by branch and category, asset history by company and date, movements by date, check-outs by status and due date).
5. 60-second server cache for summaries, keyed by company, branch scope, permissions and filters. **Refresh** bypasses it; "as of" time is shown.
6. Rows never loop queries (one query per page).
7. 10-second database statement timeout on screen queries, with a clear "narrow the filters" message.
8. Old requests are cancelled when filters change; skeletons while loading; report code is loaded only when a report is opened.
9. Load check at 1.2 million assets on a temporary database. If a summary misses its target there, add a refreshed summary table for that report only.

### Load check at 1.2 million assets (2026-12-05, one user, temporary database)

| What | Result |
| --- | --- |
| Next page of rows, most lists | under 30 ms |
| Slow row pages | tag replacements 5.7–7.5 s; additions and disposals 3.0 s; assets by custodian and warranty expiry 2.2–2.8 s; missing with aging about 0.7 s |
| Summaries that read the asset table | 2.3–10.9 s, against a target of 800 ms |
| Slowest summaries | assets by custodian (branch user) 10.9 s, depreciation 10.4 s, warranty expiry 8.8–10.1 s |
| Summaries over event tables | under 20 ms |

The slowest are near the 10-second statement limit, so they may fail with "narrow the filters" when the server is busy. Exports were not timed at this size.

## 8. Security

| Risk | Control |
| --- | --- |
| Seeing a report without rights | `report.read` **and** the report's own permission, checked on the server for run, export, print, save, schedule and download |
| Seeing another branch | Branch scope applied in every query; a requested branch outside scope returns 403. Transfers show only where either end is in scope |
| Seeing money | Value columns, KPIs, chart series, filters and sorts are removed on the server without `asset.view_financial` |
| Exporting without rights | `report.export`; asset-level rows also need `asset.export`; `report.schedule` for schedules |
| Injection | Zod-validated filters, parameterised SQL, whitelisted sort keys, escaped search text |
| Spreadsheet formulas | CSV guard; Excel cells typed as text |
| Stolen links | Random token, stored only as a hash, 5 minutes, single use, session required, same user only |
| Access removed after export | The export stores its branch and value scope; download is refused if the user's current access no longer covers it |
| Files on disk | Private storage outside the web root, never served statically, deleted after 7 days |
| Overload | Limits on concurrent and queued exports and on export requests per minute |
| Traceability | Run of finance and user-activity reports, every export, download, save and schedule change goes to the activity log |
| Other people's exports and views | Exports visible to their owner only; saved reports to owner and shared roles; company-only row security stays on |

## 9. API

| Route | Permission |
| --- | --- |
| `GET /api/reports` — catalogue filtered to what you may open | `report.read` |
| `GET /api/reports/:key` — definition and filter options | report's own |
| `GET /api/reports/:key/summary`, `…/rows` | report's own |
| `POST /api/reports/:key/export` | + `report.export` |
| `GET /api/reports/exports`, `POST /api/reports/exports/:id/link`, `POST …/:id/retry`, `DELETE …/:id` | owner |
| `GET /api/reports/downloads/:token` | owner, valid token |
| `GET/POST /api/reports/saved`, `PATCH/DELETE …/:id` | owner (read: shared roles) |
| `PUT/DELETE /api/reports/saved/:id/schedule` | `report.schedule` |

Code: `apps/api/src/reports/` (registry, one file per group, writers for CSV, Excel, PDF, export worker, scheduler) and `routes/reports.ts`. Web: `apps/web/src/pages/reports/` split into catalogue, viewer (graph, list, detail), saved, exports, windows and `reportsApi.ts`.

## 10. Database changes (new migrations from 0031; applied ones are not edited)

| Migration | Change |
| --- | --- |
| `0031_report_catalogue` | Add `view_type`, `sort_order`, `description`, `is_active` to `report_definitions`; load the 28 reports in the design's 8 groups; retire the 16 old keys |
| `0032_report_exports` | `export_downloads` (token hash, expiry, used at, IP); add to `exports`: `title`, `scope_snapshot`, `error`, `saved_report_id`; queue and expiry indexes; `last_error` on `report_schedules` |
| `0033_report_indexes` | Only the indexes proven by measurement |

Update DATABASE.md and `check:rls`. Add `check:reports` (report totals equal direct table counts).

## 11. Build order

Each phase ends with its tests passing and the app usable.

| Phase | Delivers |
| --- | --- |
| 1. Foundation | Migrations, registry, permissions and scope, catalogue from the database, viewer shell, filter chips, three styles, chart components |
| 2. First reports | Register, Tagging, Audits (13 reports) |
| 3. Remaining reports | Missing, Movements, Maintenance, Finance, System (15 reports) |
| 4. Export, print, download | CSV, Excel, PDF, print view, background worker, Exports tab, secure links, expiry |
| 5. Saved and scheduled | Save view, schedules, scheduler, notifications |
| 6. Hardening | Timing and 1.2M load check, security tests, accessibility, docs, sample data |

Reports not yet built are hidden, never shown with sample numbers.

## 12. Testing

| Test | Checks |
| --- | --- |
| Per report (all 28, table-driven) | Runs; columns match definition; totals equal an independent SQL count; filters and paging work; empty result is clean |
| Permissions matrix | Company Admin, Branch Manager, Finance, Viewer, no-report role × every report and action |
| Branch scope | A Dubai user never receives another branch's row, in screen, export or scheduled run |
| Money hiding | No value field anywhere in the JSON, CSV, Excel or PDF without the permission |
| Exports | Each format opens and matches the screen; formula strings stay text; link expires, cannot be reused or used by another user |
| Jobs and schedules | Queue, progress, failure and retry, expiry clean-up, no double run, next-run dates across month end |
| Speed | Targets in §7, including a branch-limited user |
| Browser | Every report opens; filters, drill-down, export, print, save, schedule; no overflow; accessibility scan; design match for catalogue and windows |

[16-reports.spec.ts](../../apps/web/tests/e2e/16-reports.spec.ts) is rewritten for live data.

## 13. Not in this release

Custom report builder, outside email recipients, file attachments in email, report API for other systems, pivot tables, posting depreciation runs or GL journals, Arabic layout.

## 14. Questions (with recommendations)

| # | Question | Recommendation |
| --- | --- | --- |
| Q1 | Replace the 16 catalogue keys with the design's 28 reports? | **Yes.** The design is the screen truth. Useful extras from the old list (user access review, print reconciliation) fit later |
| Q2 | Add a library for Excel files? | **Yes, `exceljs`** (streams large files). I will run an audit on it first. It cannot draw native Excel charts, so Excel gets the chart's data with in-cell bars; PDF and print get the real chart. The design's "Include the chart (PDF and Excel)" is met only partly for Excel |
| Q3 | Scheduled reports without a mail server? | **In-app notification now**, email when mail settings are available. The window says so |
| Q4 | No depreciation has been posted. What should Depreciation schedule show? | **A calculated projection**, clearly labelled, from cost, in-service date and the asset's method (else category default): straight line and double declining balance, monthly, stopping at salvage value. Finance should confirm the method |
| Q5 | Build all 28 now, or a core set first? | **All 28**, in the phase order above |
| Q6 | PDF text in Arabic or other non-Latin names? | **Embed a Unicode font.** Correct right-to-left shaping is not promised; CSV and Excel are unaffected |
| Q7 | Should Print and PDF be limited to 2,000 rows? | **Yes.** Longer PDFs are slow and unusable; Excel and CSV carry everything |

Reply "go with your recommendations" to accept all seven.
