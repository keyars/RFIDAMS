# Operations: implementation plan

Status: approved on 5 December 2026 with all recommendations. Building.

Sources: `docs/design/pages/15-operations.md`, its source file and screenshots, `docs/design/pages/05-asset-detail.md`, `docs/DATABASE.md` §10, migrations 0009 and 0016, the live Assets, Audits and Missing code, and the development database.

## 1. What the module is for

Control every movement of an asset that changes **where it is**, **who holds it**, **whether it can be used** or **whether the company still owns it**.

| Area | Question it answers |
|---|---|
| Transfers | What is moving between branches, and did all of it arrive? |
| Check-outs | Who holds what, what is overdue, and what must a leaver return? |
| Maintenance | What is due for service, what was done and what did it cost? |
| Disposals | What is leaving the register, and who approved it? |

The web admin requests, approves, reviews and records. Handhelds do all scanning (`docs/DATABASE.md` scope rule).

## 2. Where we are

| Area | State |
|---|---|
| Web page (`OperationsPage.tsx`, 1,160 lines) | All four tabs, the transfer detail and three windows, all hard-coded. |
| API | No `/api/operations` or handheld operation routes. |
| Tables | `movements`, `transfers`, `transfer_items`, `checkouts`, `employee_clearances`, `maintenance_schedules`, `maintenance_logs`, `disposals` exist (migration 0009). |
| Permissions, lookups, numbering | Seeded. |
| Reusable from earlier modules | Approval engine, notifications table, move freeze, branch-scope pattern, CSV export, modal and table components. |

### 2.1 Data problems found in the development database

These must be fixed first, or the live screens will show wrong numbers.

| # | Problem | Evidence |
|---|---|---|
| D1 | Transfers have no assets | 5 transfers claim 225 items; `transfer_items` has 0 rows |
| D2 | Assets say "checked out" with no check-out record | 4,949 of 5,249 |
| D3 | Two codes for one status | Database holds `under_repair` (3,675 assets); the API and screens use `under_maintenance`, so that filter cannot find them |
| D4 | Assets under maintenance have no history | 0 `maintenance_logs` |
| D5 | Disposed assets have no disposal record | 315 disposed; the only disposals are Missing write-off requests |
| D6 | An overdue check-out does not block a second one | The unique index covers `checked_out` only, not `overdue` |
| D7 | Stored overdue status is unreliable | 30 of 60 `overdue` rows are not past due; 90 `checked_out` rows are past due |
| D8 | No employee has a leaving date | "Leaving this month" and clearance would always be empty |

### 2.2 Things the design shows that the database cannot hold

| Design item | Gap | Proposed |
|---|---|---|
| Per-asset due dates, spread over months | A schedule has one `next_due_date` for a whole category | New `maintenance_due` table, one row per schedule and asset |
| Contracts expiring | No contract data | New `service_contracts` table |
| Method "Return to vendor" | Not in `disposal_method` | Add `return_to_vendor` |
| "Approved · to collect", pickup date | No field | Add `collection_date`, `collected_by`, `collected_at` to `disposals` |
| Carrier note | No field | Add `carrier_note` to `transfers` |
| Rejected transfer | No status or reason | Use `cancelled` plus `closed_reason` |
| Service report and certificate upload | Only file metadata exists; no upload | File upload to private local storage (Q7) |

## 3. Business rules

### Across the module

| # | Rule |
|---|---|
| R1 | An asset is in at most one open operation: transfer, check-out, service visit, disposal or write-off. Enforced in the database, not only in code. |
| R2 | Missing or disposed assets cannot be transferred, checked out or sent for service. |
| R3 | `checked_out`, `in_transit`, `under_repair` and `disposed` are set and cleared only by their own flow. Asset edit, bulk update and import cannot change them (same guard as `missing`). |
| R4 | Every location change writes a `movements` row. Every change writes asset history and the activity log. |
| R5 | Nobody approves their own request. |
| R6 | Users see and act only inside their branches. A transfer is visible to both its sending and receiving branch. |
| R7 | A move into or out of a location under audit waits until the audit is submitted. |
| R8 | Handheld uploads are idempotent and keep their own timestamps, so offline retries never double-count. |
| R9 | Money is copied onto the record at the time, and shown only with permission. |

### Transfers

```
Request ──► Approve (sending branch) ──► Scan out ──► IN TRANSIT ──► Scan in ──► RECEIVED
   │               │                                                  │
   └── cancel      └── reject ──► CANCELLED                           └──► PARTLY RECEIVED
                                                                              │
                                                        Resolve each item: found / returned / missing
```

- Sending and receiving branch must differ.
- Selection is either picked from the register, or decided at scan out.
- Scan out marks assets `in_transit`. Branch and location change only for items scanned in.
- Anything dispatched and not scanned in is a discrepancy. Extra and damaged items are recorded.
- Assets in transit are left out of audit expected lists, so a count cannot report them missing.
- Not-received assets go on a "Transfer discrepancies" watchlist. Any handheld read then reports them.

### Check-outs and clearance

- Check-out and check-in happen on the handheld: employee badge, asset tags, due date, condition and signature.
- Overdue and "Due soon" are worked out from the due date every time, never stored.
- Check-in restores the previous status. Damaged condition raises a maintenance flag.
- Clearance lists everything a leaver still holds: open check-outs, assets in their custody and their missing assets. It can be signed off only when each is returned, reassigned or written off.

### Maintenance

- A schedule applies to a category, sub-category or single asset. New assets that match join automatically.
- First due dates are spread across the first interval.
- Recording a service sets the next due date to service date plus interval.
- A schedule that requires a certificate cannot be recorded without a file.
- "Send for service" sets `under_repair`; recording the result returns the previous status.
- Reminders go to the location custodian the set number of days before.

### Disposals

```
Request ──► Branch Manager ──► Finance ──► APPROVED (to collect) ──► Mark disposed ──► DISPOSED
                 └────────────── reject ──► REJECTED
```

- Started from the asset record or the Disposals tab. One request per branch.
- Sale records a sale value.
- On "Mark disposed": tag voided, asset kept in the register as Disposed, removed from schedules and watchlists.
- The Disposals tab excludes Missing write-offs, which stay on the Missing page.

## 4. What "dynamic" means here

- Every list, count, KPI, side panel and status label comes from the database. No sample values remain.
- Reasons, methods' labels and maintenance types come from lookups, editable in Masters.
- Approval chains come from `approval_rules`, editable in an "Operations rules" window.
- Settings in `companies.settings.operations`: default check-out days, due-soon window, transfer overdue days, maintenance reminder days, contract expiry warning days, refresh seconds.
- Anything added (transfer, schedule, contract, request) appears without code changes, and CSV export follows the current filters.

## 5. Screens

| Screen | Content |
|---|---|
| Header | Export; the main button follows the tab; "Operations rules" for `settings.manage` |
| Transfers | 4 KPIs, table with filters and paging, "How a transfer works" |
| New transfer | From, To, reason, needed by, asset picker (search, filter, select) or "decide on the handheld" |
| Transfer detail | 5-step timeline, items with results, details, approve / reject / cancel, print delivery note (PDF), resolve discrepancy |
| Check-outs | 4 KPIs, table, "Clearance needed", extend due date, remind |
| Employee clearance | Held items with state, remind employee and manager, sign off |
| Maintenance | 4 KPIs, due list, "Contracts expiring", record service, send for service |
| Schedule maintenance | As designed, with a live count of matching assets |
| Disposals | 4 KPIs, table, rules panel, approve / reject / mark disposed |
| Asset record › More | Record service, Request disposal |
| Elsewhere | Dashboard cards and asset Timeline/Maintenance tabs read the same live data |

All screens: loading, empty and error states; filters reset paging and selection; keyboard and screen-reader support.

## 6. API

### Web

| Route | Permission |
|---|---|
| `GET /api/operations/summary`, `/options`, `/export` | `operation.read` |
| `GET /api/operations/transfers`, `/:id`, `/:id/delivery-note` | `operation.read` |
| `POST /transfers`, `/:id/cancel` | `transfer.request` |
| `POST /transfers/:id/decision`, `/:id/resolve` | `transfer.approve` |
| `GET /checkouts`, `/clearances/:employeeId` · `POST` extend, remind, close without scan, clearance sign-off | `operation.read` · `checkout.manage` |
| `GET /maintenance` · `POST/PUT` schedules, service records, send for service, contracts | `operation.read` · `maintenance.manage` |
| `GET /disposals` · `POST` request, cancel, mark disposed · decision | `disposal.request` · `disposal.approve` |
| `POST /api/files` | the permission of the record it attaches to |
| `PUT /api/operations/rules` | `settings.manage` |

### Handheld (with `x-device-id`)

| Route | Use |
|---|---|
| `GET /api/handheld/transfers` | Waiting to scan out or in |
| `POST /api/handheld/transfers/:id/dispatch`, `/:id/receive` | Scan out, scan in |
| `POST /api/handheld/checkouts`, `/checkins` | Badge, assets, due date, signature |
| `POST /api/handheld/moves` | Move within a branch |
| `POST /api/handheld/transfers` | Request from the handheld |

Reads from these also go through the existing sightings logic, so a missing or watched asset is noticed during any operation.

### Handheld simulator

There is no handheld app in this repository. Without one, a transfer cannot get past Approved. I will add a development-only script (`npm run sim:handheld`) that calls the real handheld routes, so you can scan out, scan in, check out and check in while testing.

## 7. Data

### Migrations (forward-only)

| File | Content |
|---|---|
| 0024 | New tables (`maintenance_due`, `service_contracts`), new columns (§2.2), enum value, `in_transit` status lookup, indexes, row-level security and grants |
| 0025 | Operations settings, approval rules, `disposal.approve` for Branch Manager, numbering |
| 0026 | Data repair and database guards |

### Repair of existing data

| Problem | Repair |
|---|---|
| D1 | Attach real assets from the sending branch to each transfer, matching its status; recalculate counts |
| D2 | Create check-out records for the 4,949, using the asset's custodian |
| D3 | Standardise on `under_repair` (the database value) and change the code |
| D4 | Create an open service visit for each asset under repair |
| D5 | Leave as historical; show them as "disposed before this system". No invented approvals |
| D6 | One open check-out per asset, whatever its status |
| D7 | Reset stored `overdue` to `checked_out`; work it out from dates |
| D8 | Set leaving dates on a few sample employees |

D1, D2, D4 and D8 create **sample** records in your development database. The migration for real installations only adds guards and never invents history; sample data goes in the seed scripts.

### Integrity guards in the database

- One open operation per asset (R1), via a shared lock table with a unique asset key.
- Different branches on a transfer; dates in order; non-negative money.
- Approver is not the requester (already a trigger).
- `movements` stays append-only.
- Every state change runs in one transaction with row locks, so two people cannot approve or scan the same record twice.

### Reconciliation check

A script `npm run check:operations` reports any asset whose status disagrees with its operation records, any transfer whose counts disagree with its items, and any asset in two open operations. It must report zero after migration and after the tests.

## 8. Build order

Each phase ends with its API tests passing and its screen live.

| Phase | Content |
|---|---|
| 0 | Commit the Missing work; branch `operations-live` |
| 1 | Migrations, repair, guards, status code fix, reconciliation script, seed update |
| 2 | Shared engine: operation locks, movements, history, notifications |
| 3 | Transfers: API, handheld routes, simulator, list, new, detail, discrepancy, delivery note, Missing recovery on receipt |
| 4 | Check-outs and clearance |
| 5 | Maintenance, schedules, service records, file upload, contracts, daily reminder job |
| 6 | Disposals, asset record actions |
| 7 | Operations rules window, export, dashboard links, docs |
| 8 | Full verification (§9) and report |

This is about three to four times the size of Missing. Stopping after any phase leaves a working screen.

## 9. Testing

| Level | What is covered |
|---|---|
| API tests, one file per area | Every rule in §3; every route; each status change and each refused change |
| Permissions | Each route as Company Admin, Branch Manager, Store Keeper, Finance and an Auditor; other-branch access refused; money hidden without permission |
| Data integrity | Two simultaneous requests for one asset; double approve; double scan upload; offline upload arriving late; rollback on failure |
| Cross-module | In-transit assets excluded from audits; transfer receipt recovers a missing asset; disposed assets leave Missing watchlists; Assets filters and Dashboard counts match Operations |
| Migrations | Fresh database: migrate and seed; copy of current data: migrate, then reconciliation reports zero |
| Security | `check:rls` passes with the new tables; upload type and size limits |
| Browser tests | `15-operations.spec.ts` rewritten for live data: each tab and window, a full transfer using the simulator, a two-person disposal, accessibility and overflow at both screen sizes |
| Regression | All existing API, database and browser tests |
| Scale | Lists and KPIs timed on the 105,000-asset database; target under 1 second |

Existing tests that expect exact counts (105,018 assets and similar) already fail because the data has moved on. I will change them to compare against live database counts, so test results are clean and meaningful. I will also fix the screen-reader labels on the six dashboard cards found during Missing testing.

Tests create their own records and clean up. Append-only history and approval records stay.

## 10. Not in this release

- Email or SMS sending: reminders are saved as in-app notifications. There is no notifications screen yet.
- The handheld app itself, and sign-in for handheld-only users.
- Depreciation runs and GL posting, including disposal journal entries.
- "Report tag damaged" and "Correct location" in the asset record's More menu.

## 11. Questions to confirm

Each has a recommendation. "Go with your recommendations" accepts all of them.

| # | Question | Recommendation |
|---|---|---|
| Q1 | Who approves a transfer the Branch Manager requested themselves? | Company Admin |
| Q2 | Not-received items: open a Missing case straight from "Resolve discrepancy"? Today only an approved audit can. | Yes, as a second route, with a required note |
| Q3 | Allow check-in or return on the web when the item cannot be scanned? | Yes, with a required note, marked "without scan" |
| Q4 | Disposal approval: design says Branch Manager then Finance, but Branch Manager cannot approve disposals today | Give Branch Manager the permission for own branches |
| Q5 | Store Keeper appears as a disposal requester in the design but lacks the permission | Keep permissions as they are; an administrator can change the role |
| Q6 | Request numbers: design shows `DS-0412`, database is set to `DSP-0001` | Use `DS-{seq:4}` to match the design |
| Q7 | Service reports and certificates need file upload | Add it now: PDF and images, 10 MB, private local folder (one new library, `@fastify/multipart`) |
| Q8 | Contracts: where are they edited? | From the Maintenance tab ("Contracts expiring" panel) |
| Q9 | Design shows both "Requested" and "Waiting approval" for transfers | "Requested" while assets are still to be chosen on the handheld; "Waiting approval" once the list is set |
| Q10 | Create the sample records described in §7? | Yes, in development only |
