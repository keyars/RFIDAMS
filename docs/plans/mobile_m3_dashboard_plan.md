# Mobile app: M3 Dashboard implementation plan (with data sync after branch choice)

Status: **built (D-01 to D-06), checked on the iOS simulator for launch only; screens D-02 to D-06 not yet compared to designs or device-tested**. Date: 2026-12-06.
Source of truth: [MOBILE_APP.md](../mobile/MOBILE_APP.md) (§5.5 route map, §7 local data and sync, §10 M3, §11 API) and the six designs `D01` to `D06` in `docs/mobile/screenshots/` and `docs/mobile/source/`. Overall plan: [mobile_implementation_plan.md](mobile_implementation_plan.md).

M1 (global shell items still open) and M2 (scanner screens) are left for later, as agreed. M3 does not need the scanner. On iOS, anything that would scan shows the "No scanner integrated" alert, as everywhere else.

## 1. What M3 is

Six screens, all read-only apart from layout and filters.

| ID | Screen | What it shows |
| --- | --- | --- |
| D-01 | Dashboard | Active audit banner, Today / Week / Month filter, 10 data cards + "Waiting to sync", My audits, 4 charts, 5 list tabs, Quick actions |
| D-02 | Card detail | The exact rows behind one card's number, with filters and sort |
| D-03 | Audit coverage | Locations by branch: coverage %, last audit, next due, "Start" |
| D-04 | Missing and misplaced | Two tabs, age bands, groups by location, "Find" |
| D-05 | My performance | Audits done, items scanned, accuracy, scans per hour, per-day chart |
| D-06 | Customize | Show, hide and reorder the sections; Reset; Save |

## 2. The rule for this plan: nothing typed into the app

Every label, number, colour, list and limit comes from one of four places. Nothing is copied from the design pictures.

| Source | Used for |
| --- | --- |
| **Server settings** (`heartbeat` settings, company settings, audit rules) | Offline limit, auto-lock, currency, time zone, week start, date and number formats, coverage target, sync interval, audit frequency |
| **Server data** (pulled into the local database) | Branches, locations, categories, assets, tasks, watchlist, missing cases, notifications |
| **Server aggregates** (new dashboard summary routes, section 5) | Branch-wide numbers the handheld does not hold rows for |
| **The handheld itself** | Outbox ("Waiting to sync"), the active scan session, layout choice, filters, reader state |

Specific consequences:
- "AED" is never written in the app. The currency comes from the company setting, and money is hidden when the person lacks `asset.view_financial` (the web dashboard already does this).
- Status colours and chip texts come from the design tokens by status key. Category bar colours come from the category (if the master has a colour), otherwise from a fixed token sequence in category order. The web's hard-coded category colour map is not copied.
- "Today / Week / Month" are computed from the company time zone and week start, not the phone's.
- "Target 100%" is shown only if the company has a coverage target in its audit rules. Otherwise that line shows nothing.
- If a section has no data, it shows an empty state from the design system (not placeholder numbers). If a permission is missing, the section is hidden.

## 3. Where each number comes from

This table is the heart of the plan. "Local" means the encrypted database on the handheld and works offline. "Snapshot" means a server aggregate that is cached locally with its "as of" time, so it also shows offline, marked as of the last sync.

| D-01 element | Source | How it is worked out |
| --- | --- | --- |
| Active audit banner (74%, 742 of 1,000, 9 misplaced, 4 unknown, "Started 08:42") | Local | The open `scan_sessions` row for this user and its `scan_reads`. Hidden when none. Until P5 (scan engine) exists there is no session, so the banner stays hidden. |
| My tasks (5, "2 done · 3 to go") | Local | `audit_tasks` + `tagging_jobs` + `transfers` + `checkouts` assigned to this user in the chosen branch, split by status and the period |
| Overdue (1, "Yard Section 4 · 3 days") | Local | Tasks past `due_date`; sub-line shows the oldest. Today comes from the server's clock offset, not the phone's. |
| Assets offline (4,272, "My task locations, 2 branches") | Local | Count of downloaded `assets`; locations and branches counted from `offline_packages` |
| Audited (1,930, "3 locations") | Snapshot | Sessions approved in the period for the branch |
| Coverage · 30 d (86%, "+4 pts this month") | Snapshot | Locations audited on time ÷ locations due, same rule as the web dashboard and Reports. The change compares with the previous 30 days. |
| Found accuracy (99.4%) | Snapshot | Found ÷ expected over approved sessions in the period |
| Missing (37, "AED 61,400 · 3 new") | Snapshot (+ local `missing_cases` stream for lists) | Open `missing_cases` for the branch; value only with the financial permission; "new" = opened in the period |
| Misplaced (12, "9 in IT Store now") | Snapshot | Open misplaced results; the sub-line names the location with most |
| Unknown tags (4) | Snapshot | Unresolved unknown tags from sessions |
| Tags to assign (380, "Floor 3 laptops") | Local | Open `tagging_jobs` for this user; the sub-line is the biggest job's name |
| Waiting to sync | Local | Count of `outbox` rows; "Synced 2 min ago" from `sync_cursors.last_pulled_at` / last upload |
| My audits (4 rows) | Local | The user's recent `scan_sessions` with status (in progress, waiting approval, approved, redo) and the rejection note |
| Audit progress by location (bars) | Local + snapshot | Tasks' expected counts from local; progress from open sessions; branch totals from snapshot |
| Found vs missing · last 14 days | Snapshot | Daily found and missing counts for the branch; the scale is computed from the data, not fixed at 2,500 |
| Coverage by category · 30 days | Snapshot | Per-category coverage; categories come from the master |
| My scans per hour · today | Local | The user's own `scan_reads` bucketed by hour in the company time zone |
| Lists: Due today, Overdue, Recovered, Watchlist near me, To redo | Local | Tasks by due date; recovered from `missing_cases` stream; `watchlists` + `watchlist_hits`; rejected sessions |
| Quick actions (Start audit, Tag assign, Find missing, Look up) | Local | Shown only if the person's permissions allow the action (`audit.execute_handheld`, tagging, etc.) |
| Header: branch name, bell badge, sync dot | Local | Branch chosen in S-06; unread from `notifications`; sync state from the sync engine |

D-02 to D-06 use the same sources. Their data needs are in section 6.

**One decision here differs from the pack** (flagged again in section 11): the pack says D-01 reads assets and missing cases locally. That works for personal and task data, but the handheld only holds assets for task locations, so a branch-wide "Missing 37" or "Coverage 86%" cannot be counted locally without downloading the whole branch (up to 1,000,000 assets). So branch-wide aggregates come from the server as a small snapshot and are cached with their time. This keeps the app fast and still readable offline.

## 4. Sync after the branch is chosen (the part you asked for)

Today S-06 stores the chosen branch and opens the Dashboard with nothing loaded. The new flow:

```
S-04 sign in ──► S-06 choose branch ──► Continue
                                          │
                              [Getting your branch ready]   (first sync, resumable)
                                          │
                                       Dashboard (D-01)
```

### 4.1 What "synced" means, in order

The scope of everything below is one branch: the one chosen in S-06, limited to what this person and this handheld may see. The branch is sent as `?branch=<id>`, the same way the existing `audit-tasks` route already works.

| Step | Stream | What is pulled | Needed by D-01? |
| --- | --- | --- | --- |
| 1 | `settings` | Device settings, company formats (currency, time zone, week start, date/number formats), audit rules, permissions, sync interval | Yes: first, because later steps use them |
| 2 | `masters` | Categories, sub-categories, lookup values, tag types, employees (only what the app uses) | Yes: category chart, lists |
| 3 | `locations` | The branch's location tree with `path`, `last_audited_at`, audit frequency | Yes: coverage, tasks |
| 4 | `tasks` | This person's audit tasks, tagging jobs, transfers, check-outs, maintenance due, in the branch | Yes: cards, lists, My audits |
| 5 | `watchlists` | Watchlist items and recent hits | Yes: list tab, "Find missing" |
| 6 | `missing` | Open and recently recovered `missing_cases` for the branch | Yes: Missing, Recovered, D-04 |
| 7 | `notifications` | Unread and recent notifications for the bell | Yes: badge |
| 8 | `assets` | Assets and their tags **only for the locations in the person's tasks** (reason `task`), plus any locations added by hand later (reason `manual`) | Not for D-01 numbers, but needed before any scan. Runs after the dashboard opens, in the background |
| 9 | `dashboard snapshot` | The aggregates in section 3 | Yes |

Steps 1 to 7 and 9 gate the Dashboard (they are small). Step 8 does not: the Dashboard opens as soon as 1 to 7 and 9 are done, and the asset download continues with a progress line on the "Assets offline" card and in SY-04. This keeps the first screen fast even with 100,000 assets.

### 4.2 How a stream is pulled

- Request: `GET /api/handheld/sync/{stream}?branch=<id>&cursor=<opaque>&limit=<n>`.
- Reply: `{ rows, deleted: [ids], nextCursor, hasMore, serverTime, pageSize }`. The server decides the page size and tells the app; the app does not hard-code it.
- The cursor is the keyset `(updated_at, id)` from `sync_cursors` (DATABASE.md §13.2), kept per device, per stream and per branch.
- Each page is written to the local database in one transaction, and the cursor is saved in the same transaction. If the app is killed mid-way, the next run continues from the last saved page. Replays are safe because rows are upserted by id.
- Deleted rows (soft-deleted, or no longer in scope) come as `deleted` ids and are removed locally.
- `serverTime` on every reply is used to keep a clock offset, so "today", "overdue" and the offline limit do not depend on the phone's clock.

### 4.3 When sync runs

| Trigger | Behaviour |
| --- | --- |
| After branch choice (S-06 → Continue) | First sync as above. Resumes if interrupted. |
| App opens or comes back to the front | Heartbeat first (already built), then a quick pull of streams that changed |
| Every N minutes while online and not scanning | `N` comes from the device profile (the pack says 15). If the profile has no field yet, we add one on the server instead of hard-coding it. |
| "Sync now" (SY-01, S-07 C, pull to refresh on D-01) | Immediate |
| After an upload batch | Pull the streams the upload could change (tasks, missing) |
| Never | During an active scan; on mobile data if "Wi-Fi only" is on (SY-01 switch) |

### 4.4 What the person sees

- On Continue, the button shows progress with the step names from the table ("Settings", "Locations", "Tasks"…) and a determinate bar. There is no design for this moment in the pack, so it reuses the S-06 layout and the S-07 progress bar style. **This needs your approval** (section 11, question 2).
- Offline at first sync: the person cannot continue (nothing downloaded yet). The message says so and offers "Try again".
- Partial failure after the dashboard opened (for example assets): the sync dot shows the failed state (G-03), and "Sync failed" is retried with the pack's back-off (30 s, 1, 2 … up to 15 min).

### 4.5 Switching branch later (MO-02, outside M3 but the sync must allow it)

- Cursors are kept per branch. Switching branch with items waiting asks "Sync and switch": upload first, then pull the new branch.
- Data for the old branch that is not in the new scope is removed once the outbox is empty. A person never keeps data they no longer need.
- Sign-out keeps the encrypted database for offline PIN sign-in (decided earlier); wipe erases it (already built for the key and settings; the database wipe is added here).

## 5. Server work (a slice of P3-server)

Existing handheld routes stay. New routes are added, signed and branch-scoped like the others, each with tests. All are under `/api/handheld/`.

| Route | Purpose | Notes |
| --- | --- | --- |
| `GET sync/settings` | Company formats and rules in one place | Includes currency, time zone, week start, coverage target, sync interval, formats. Today these are spread over web settings only |
| `GET sync/masters`, `sync/locations`, `sync/tasks`, `sync/watchlists`, `sync/missing`, `sync/notifications` | Keyset-paged streams with tombstones | One shared helper builds the cursor, the page and the `deleted` list, so every stream behaves the same |
| `GET sync/assets` | Assets and tags for the person's task locations (and manual packages) | Reuses the scope rules of the existing expected-list route; row security applies |
| `POST sync/packages` | Add or remove a manual location | Table `offline_packages` already exists |
| `GET dashboard/summary?branch=&period=` | Section 3 snapshot (cards and charts) | Reuses the queries behind the web dashboard where they match; period range computed in the company time zone |
| `GET dashboard/coverage`, `dashboard/missing`, `dashboard/performance` | D-03, D-04, D-05 | D-05 is per person, so it reads only that person's sessions |
| `GET` / `PUT dashboard/layout` | D-06 layout | Uses `dashboard_layouts` with `client = 'handheld'` (the column already supports it) |

Database changes: indexes for the cursor on each stream table (`updated_at, id`), and, only if missing, `deleted_at` on tables that are streamed. A new migration is written only if a column is genuinely absent; each is checked against DATABASE.md first.

Every route has tests for: scope (a person cannot read another branch), paging and cursor continuation, deletion, and the financial permission hiding money.

## 6. What D-02 to D-06 need

| Screen | Data | Notes |
| --- | --- | --- |
| D-02 Card detail | The rows behind the card: `GET` per card kind, or local query for local cards | Header says "Missing · 37 assets" from the real count; the filters (Location, Age, Category) use the master lists; Sort by last seen, value or location. The three header tiles (count, book value, new) come from the same data. Each of the 11 card kinds has its own row layout, listed in the build step |
| D-03 Audit coverage | Locations (local), snapshot coverage per location | Branch groups collapse; "Start" opens SC-01 pre-filled (alert on iOS) and only shows when a task exists and the person may audit |
| D-04 Missing and misplaced | `missing` stream (local), misplaced from snapshot | Age bands (0–7, 8–30, 31–90, over 90) come from a server setting or the audit rules, not typed. "Find" opens the signal finder (alert on iOS) |
| D-05 My performance | `dashboard/performance` | Chart days follow the period; "Best day" sentence is computed from the data; Sunday wording only if the data shows a day off |
| D-06 Customize | Local layout, saved to the server layout row | Sections are the 9 in the design; a section the person has no permission for does not appear in the list |

## 7. Local database (the minimum M3 needs)

The pack's choice is kept: encrypted SQLite (SQLCipher). The key is created in the device key store and never leaves it. Tables for M3: `branches`, `locations`, `categories`, `lookup_values`, `tag_types`, `employees`, `assets`, `asset_tags`, `audit_tasks`, `tagging_jobs`, `transfers`, `checkouts`, `missing_cases`, `watchlists`, `watchlist_hits`, `notifications`, `offline_packages`, `sync_cursors`, `dashboard_snapshots`, `dashboard_layout`, `outbox` (empty until P5, but created now so "Waiting to sync" is real), `app_prefs`.

- Same column names as `DATABASE.md`, plus `server_version` and `updated_at`.
- A numbered migration list on the handheld, so a new app version upgrades the schema without losing waiting uploads.
- Native module: `op-sqlite` with SQLCipher. It needs a native rebuild of the iOS and Android apps (same rule as before: rebuild, then check in the simulator before saying ready).
- The wipe in S-07 E is extended to erase the database file as a third step.

## 8. App structure

```
src/data/db/            open, migrations, key handling
src/data/repos/         one repository per table (read helpers, upsert by id)
src/sync/               engine, stream definitions, cursors, scheduler, clock offset, progress store
src/dashboard/          queries (local), snapshot client, period maths (time zone), layout store, permissions gating
src/screens/dashboard/  D01 … D06 and their pieces (cards, charts, list tabs)
```

- Screens read through hooks that read the local database and re-render when a sync writes; they never call the API directly.
- Charts are drawn with `react-native-svg` from the data (axis scales are computed, not fixed).
- The period filter and branch are in a store; changing the period re-queries; the snapshot is requested for the period and cached per period.

## 9. Build steps, in order

Each step ends with tests and, for screens, the comparison against the design picture (the check I missed before). I do not report a screen as done until I have compared the simulator screenshot with the design and listed any difference.

| # | Step | Done when |
| --- | --- | --- |
| 1 | **Contracts**: write the stream and summary shapes into `docs/HANDHELD-API.md` and confirm them | You have seen the shapes |
| 2 | **Server streams** (settings, masters, locations, tasks, watchlists, missing, notifications, assets) with cursor helper and tests | API tests pass, including scope, paging, deletion |
| 3 | **Server dashboard routes** (summary, coverage, missing, performance, layout) with tests | Numbers match the web dashboard for the same branch and period |
| 4 | **Local database** and migrations, encrypted, wipe extended | Opens, upgrades, erased by wipe, key stays in the key store |
| 5 | **Sync engine** and the first-sync step after S-06, with progress, resume, back-off, clock offset | Kill the app mid-sync and it resumes; flight mode shows the right messages; 100,000 assets download without freezing the screen |
| 6 | **Dashboard data layer**: period maths, local queries, snapshot cache, permission gating | Unit tests for time-zone day, week and month edges, overdue, counts |
| 7 | **D-01** | Matches `D01-Dashboard.png` in every section; every card, chart, list and action opens its target |
| 8 | **D-02, D-03, D-04, D-05, D-06** | Each matches its design picture; layout survives restart and syncs to the server |
| 9 | **Offline and edge states**: no data, no permission, stale snapshot ("as of"), huge numbers, extra-large text, high contrast | Checked on every screen |
| 10 | **Android build** (JDK 17) and a real handheld check | Marked "built, not device-tested" until it runs on the C72 |

## 10. Known limits until later phases

- **No scan engine yet (P5):** the active-audit banner, "My audits", "Scans per hour" and D-05 stay empty on a handheld that has not scanned. They are built and unit-tested with test data inside automated tests only, and checked for real on the Chainway handheld.
- **No scanner on iOS:** "Start audit", "Find with signal" and "Look up" show "No scanner integrated".
- **Push (FCM)** is separate; the bell uses the `notifications` stream fetched on sync.
- **Install update** (S-07 D) is still not built.
- **Real handheld:** the API must listen on the network (`HOST=0.0.0.0`) and `HANDHELD_SERVER_URL` must be set; not needed for the simulator.

## 11. Questions for you (my recommendation first)

1. **Branch-wide numbers: server snapshot, cached locally (recommended), or download the whole branch and count on the handheld?** The pack implies the second. The first is faster, smaller and works offline as "as of last sync". It differs from the pack text, so I need your yes.
2. **First-sync screen: reuse the S-06 layout with a progress bar on the Continue button (recommended), or you supply a design?** There is none in the pack.
3. **Should the Dashboard open before the asset download finishes (recommended)?** The assets keep downloading in the background; the person can see tasks and numbers straight away. Scanning waits for the assets of its location.
4. **Money on the dashboard:** hide when the person lacks the financial permission, as the web does (recommended).

When you answer, I will start with steps 1 to 3 (server) because every screen depends on them.
