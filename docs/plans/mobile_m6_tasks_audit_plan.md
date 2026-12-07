# Mobile app: M6 Tasks and audit, implementation plan

Status (2026-12-07): **plan, waiting for your answers to section 12, then build.** Nothing in this plan is built yet.
Source of truth: [MOBILE_APP.md](../mobile/MOBILE_APP.md) section 10 "M6 · Tasks and task flows" and the A-rows of the build map, the designs `T01-Tasks`, `T01-Tasks-Calendar`, `T02-TaskDetail`, `A03-AuditItem`, `A07-AuditStatus` (PNG and `.dc.html` in `docs/mobile/`), the server (`handheld-sync.ts` tasks stream, `handheld-audits.ts`, `audit-engine.ts`, migration 0008) and the earlier plans (M3, M4, M5 parts 1 and 2, M6 inventory actions).

## 0. What this plan covers, and what it does not

| Screen | What it is | State today |
| --- | --- | --- |
| **T-01 Tasks** | The Tasks tab: list or calendar, tabs Today / Upcoming / Overdue / Done, type filter, group by location, "My audits" | Placeholder |
| **T-02 Task detail** | One task: summary, facts, notes, attachments, activity, Start or Continue | Placeholder |
| **A-03 Audit item** | One asset inside an audit: why it is where it is, mark found by barcode or QR, find it, note and photo | Not built |
| **A-07 My audits** | Status of the audits you ran: on hold, waiting for approval, approved, rejected with the reviewer's comment, Start re-audit | Not built (D-01 already has a small "My audits" card that will link here) |
| A-01, A-02, A-04, A-05, A-06 | Start an audit from a task, the live audit, a misplaced item, the missing finder, the report | **Already built** (SC-01 to SC-03, SC-08, SC-10, M5). This plan only connects them to tasks |

Task types shown in T-01 and opened from T-02: **Audit** (fully built here), **Tagging**, **Transfer**, **Return due** (check-in) and **Find missing**. The five types are all listed and open the right screen. The flows behind Tagging (TA-01 to TA-05) and Transfer (TR-01 to TR-03) are separate plans (question 1); until they exist those two open their placeholder with the task in the params, so nothing is a dead end. Return due opens CO-02 and Find missing opens SC-08, both already built.

Out of scope: the full Calendar screens CA-01 to CA-04 (M7; T-01 contains the month view the design shows and its "Full calendar ›" link opens the CA-01 placeholder), notifications N-01 (M7; only the deep links into T-02 and A-07 are wired here), tag writing (removed by decision).

### What can be tested where
The iPhone simulator has no scanner. T-01, T-02, A-07 and the tasks data need **no scanner**, so they are tested fully, end to end, against the real server. A-03 "Mark found by barcode or QR" and the audit flows behind **Start** need the reader and keep the "No scanner integrated" alert; they are "Built, not device-tested" until a C72.

## 1. Business rules (the app must agree with the server and the web)

### 1.1 Which tasks a person sees
- Audit tasks of the **working branch**, assigned to this person, to this handheld, or to nobody (the server already filters; the phone shows what it got). Cancelled tasks never show.
- A task stays in the stream while open (not started, in progress, on hold, to review, re-audit) and for **30 days after** it is finished, so the Done tab has something to show. Everything older disappears at the next sync.
- Tagging jobs (open or in progress, or finished in the last 30 days), transfers of this branch (approved, dispatched, in transit, partly received, or finished in the last 30 days), open check-outs of this branch (for "Return due"), and missing cases (for "Find missing").
- Nothing here is typed in the app: titles, counts, dates and names all come from the synced rows.

### 1.2 Tabs (all dates in the company's time zone, from the server's "today")
| Tab | Rule |
| --- | --- |
| **Today** | Not finished, due today. Also anything the person has started and not finished that is due today. |
| **Upcoming** | Not finished, due after today. |
| **Overdue** | Not finished, due before today (red count). |
| **Done** | Finished from this person's side within the last 30 days: audit `to_review`, `approved`; tagging `completed`; transfer `received`, `partially_received`; check-out returned; find: all found. Same "finished" sets as the dashboard. |

A task that has no due date goes under Upcoming. Counts in the tab labels equal the number of rows shown with the current type filter (never a different number).

### 1.3 Status chips (wording from the design)
Audit: **Not started**, **In progress** (with progress bar and %), **On hold** (the report is saved but not confirmed on this handheld), **Waiting for review** (submitted, `to_review`), **Approved**, **Re-audit** (rejected; the reviewer's comment is shown), **Cancelled** is never listed. Tagging: Open, In progress, Done. Transfer: Approved (ready to scan out), In transit, Partly received, Received. Return due: **Due today**, **Overdue N days**, **Due in N days**. Find: "N missing".

**Local state beats the server's** while it is newer: an audit that is `on_hold` or `queued` on this handheld shows "On hold" or "Sending…" even though the server still says "in progress", and its progress is the local found / expected. When the server catches up (after upload) the server's status shows.

### 1.4 What Start / Continue does
| Task | Button | Opens |
| --- | --- | --- |
| Audit, not started | **Start audit** | SC-03 with `{locationId, taskId}` (A-01: SC-01 and SC-02 are skipped because the place is already known) |
| Audit, in progress or on hold | **Continue audit** (on hold: **Open report**) | SC-03 with the saved session, or SC-10 if on hold |
| Audit, re-audit | **Start re-audit** | New session linked to the same task (`beginAudit` with the task), keeps the old report visible in A-07 |
| Audit, to review or approved | none (read only), shows "Open report" if the report is on this handheld | SC-10 read only |
| Tagging | **Start tagging** | TA-01 placeholder with the job |
| Transfer, approved | **Scan out** | TR-02 placeholder with the transfer |
| Transfer, in transit or part received | **Scan in** | TR-03 placeholder |
| Return due | **Check in** | CO-02 with `{assetId}` |
| Find N missing | **Open the finder** | SC-08 in list mode (the place if the task has one) |

Scan-needing starts show the iOS alert "No scanner integrated" first (rule), then go on once a scanner exists.

### 1.5 Audit rules that matter here (already enforced by the server and the M5 engine)
- Only the counter who started a session can change it; the counter cannot approve their own audit.
- A task that needs approval goes to `to_review` after submit; a rejected report puts it back to `re_audit` with the reviewer's comment; approval applies moves, missing cases and recoveries.
- Starting a second audit on the same place while one is open continues the open one (M5 `beginAudit`), so a task can never have two open sessions on one handheld.

## 2. Server work (gaps found by reading the code)

1. **Task code.** The design shows "task AT-2311"; `audit_tasks` has no code. Add `task_code` (sequence `AT-`, backfilled in due-date order, unique per company) so the phone and the web show the same reference. Migration 0029.
2. **Notes and attachments for T-02.** Add `audit_tasks.assigner_note` (text, 1,000 chars) and a link table `audit_task_files` (task, file, kind). The web audit task screen gets a note box and attach button (small change; question 3). Without data the two sections are simply not shown.
3. **Assigned by.** The tasks stream returns `created_by` name and role (join users and roles), and `assigned_to` (user name, or "this handheld" / team name).
4. **Scope and categories.** The stream returns the plan's category names (from `category_scope`, empty = "All") and whether the location has its working set kept on this handheld (already known to sync as `kept_by_task` / downloaded).
5. **My audits list.** New `GET /api/handheld/audit-sessions?mine=1&days=90`: the sessions this person started in the last 90 days (any device), with place, status (`finished`, `submitted`, `approved`, `rejected`), submitted time, found / expected / found %, `review_comment`, reviewer name, task id and whether the task is waiting for a re-audit. Needed because the tasks stream only carries the latest session of tasks still in the 30-day window.
6. **Re-audit start.** Confirm `POST /audit-sessions` accepts a task in `re_audit` and links the new session (audit-engine line 701 sets the status); add the test. If it refuses, fix it.
7. **Find-missing task.** Sync already sends missing cases; add a small `missingSummary` to the tasks reply (count per location, oldest `missing_since`) so the "Find 8 missing" row and its sub-line ("From audits and watchlists") are computed on the server, not guessed.
8. **Task activity.** The tasks stream returns, per audit task, a short event list (created, assigned, started, paused, submitted, approved or rejected with the comment, re-audit) built from sessions and `audit_task` timestamps, newest first, at most 10.
9. **Unread / deep links.** `payload.link` for new tasks and rejected audits points to `/tasks/:id` and `/audits/:id` (checked in the notifications code; added if missing) so N-01 can open T-02 and A-07 in M7.

Server tests (real API, one file at a time): the tasks stream carries the new fields; a task assigned to someone else is not returned; Done window of 30 days; a rejected session puts the task into `re_audit` and the comment arrives; the `mine=1` list shows only my sessions; re-audit session links to the task; notes and attachments appear after the web adds them; task codes are unique and stable.

## 3. Phone data layer (`src/tasks/`)

- **Schema (phone, migration index 4):** add the new columns to the synced rows by storing them in the existing JSON `data` (no new tables for the stream); new table `task_files` is **not** needed (attachments are read from the row's JSON). New table `my_audits` (id, task_id, location_name, status, submitted_at, found, expected, comment, reviewer, fetched_at) filled from the new endpoint (kept 90 days, replaced each sync). Task reading is local; offline always works.
- **`model.ts` (pure, fully unit tested):** `buildTasks(rows, localSessions, today, tz)` returns one `TaskRow` list for every type with `{kind, id, title, sub, due, dueText, late, status, chip, progress, location, done, openTo}`; `tabOf(task, today)`; `countsByTab`; `filterByType`; `groupByLocation`; `monthGrid(year, month, tasks, today)` (6 weeks, Monday first as designed, dots per type with the design's colours, today ring, overdue red); `dayList(date)`.
- **`useTasks.ts`:** reads the local database, merges the local audit sessions, refreshes after every sync step and when returning to the screen, never throws (an error becomes a retry card).
- **`actions.ts`:** `openTask(nav, task)` implements the table in 1.4, including the scanner alert and "this task is already running on another handheld" (server says the task has a different `latest_session_id` owner: shown as a note, the person can still continue their own).
- **My audits:** `myAudits.ts` merges (a) on-hold and queued sessions on this handheld, (b) the server list, de-duplicated by session id, newest first; the local state wins until uploaded.
- All numbers use the existing helpers (`int`, `formatDate`, company time zone and date format from settings).

## 4. Screens

### 4.1 T-01 Tasks (tab)
Header "Tasks · {branch} ▾" (the branch name opens S-06 switch, as the other tabs), sync dot and bell with the unread count (ScreenFrame already does these).
- **List | Calendar** toggle (remembered per person on the handheld) and **My audits** button (opens A-07, shows a red dot when a report was rejected).
- **Tabs** Today n / Upcoming n / Overdue n (red) / Done n, with counts computed for the current filter.
- **Type chips** All, Audit, Tagging, Find, Transfer (design) plus **Return** for check-ins; a chip is hidden when the company never has that type, and shows its count when selected.
- **"n tasks" line** and **Group by location** toggle (groups headed by the place path; group order by earliest due).
- **Rows** exactly as designed: icon by type in its colour, title, sub-line, due text right ("Today", "Tomorrow", "Mon 14 Dec", "Overdue 3 days"), status chip or progress bar with percent. Tapping a row opens T-02. Pull to refresh runs a sync. Long titles wrap to two lines, never overflow.
- **Calendar view:** month grid with dots (up to three per day, then +), today filled blue, selected day outlined, prev and next month, the day's list underneath ("Thu 3 DECEMBER · 6 TASKS · TODAY"), and "Full calendar ›" (CA-01 placeholder).
- **States:** first sync not finished (skeleton), no tasks ("Nothing assigned to you" with the next sync time), error with Try again, offline banner from the shell (the data is still shown), very large lists (500 tasks) in a virtualised list.
- The existing D-01 "Tasks" card, "Overdue" card, "Active task" card and quick actions are re-pointed to T-01 with the right tab and filter.

### 4.2 T-02 Task detail
Opens from T-01, D-01, notifications and SC-02. One layout per type, same frame; all values from the row.
- **Audit (as designed):** title "Audit · {path}", sub "{plan} · task {code}"; top card with type chip, status chip, due ("Due today", red when late), progress bar and %, and the counts line "726 of 980 found · 12 unknown · 3 misplaced · last saved 10:42" (from the local session when there is one, otherwise the server's). Facts table: Scope, Categories, Expected, Assigned by (name · role), Assigned to, Offline (Downloaded ✓ · n assets, or "Not on this handheld · Download" which keeps that place offline). Notes from the assigner (yellow card), Attachments (photos open in the app, documents say "Open on the web"), Activity list. Footer: **Find missing** (only when the task has missing items) and the Start or Continue button from 1.4. A rejected task shows the reviewer's comment in a red card above the facts and the button reads **Start re-audit**.
- **Tagging:** job code, method, target / done / skipped / problem counts with a bar, due, place, Start tagging.
- **Transfer:** code, from and to branch, item count, needed by, status, Scan out / Scan in.
- **Return due:** person, asset (opens I-08), out since, due, Check in.
- **Find missing:** how many, oldest missing, places, **Open the finder**.
- Back goes to where the person came from. If the task disappeared after a sync ("This task is no longer assigned to you") the screen says so and offers Back; no crash.

### 4.3 A-03 Audit item
Opens from an SC-03 row (tap on a Missing or other row; the Find and Confirm buttons stay on the row). Content from the audit session and local asset: icon, code, name, chip "Missing in this audit" / Found / Unknown / Misplaced / From lost; table: In this audit (Not read yet / Read 3 times, last 10:42), Belongs to (full place), Last seen (date, place, reader), Custodian (or "Pool (no custodian)"), Tag (RFID + QR, EPC tail). Block "The RFID tag did not answer": **Mark found by barcode or QR** (dashed green; scanner alert on iOS; on a real scanner reads a barcode or QR and accepts it only when it is this asset's code, otherwise "That is another asset"), and **Look for it with the signal finder** (SC-08 for this asset). **Note and photo** (note up to 500 characters saved with the decision as `action_note`; one photo through the same compressed-photo path as I-09, uploaded by the outbox) and **Save and back to audit**. Marking found records the read as a barcode read (`method` barcode) and decides it Found, with the engine's rules (counts, undo, the report). A tag-less asset only offers the barcode route.

### 4.4 A-07 My audits
Header "My audits · Status of audits you ran". Filter chips All n, On hold n, Waiting n, Approved n, Rejected n (rejected is in the design's chip row but off screen). Cards with a coloured left edge (amber on hold, blue waiting, green approved, red rejected): place, status chip, "Started today 09:10 · 471 of 486 found · report not confirmed" / "Submitted today 18:56 · 950 of 980 found (97%) · waiting to sync" / "Submitted 30 Nov · 1,265 of 1,270 found (99.6%)". On hold: **Open report** (SC-10). Rejected: the reviewer's comment (name and text) in a red box and **Start re-audit**. Waiting to sync shows what is queued and its error if the upload failed, with **Open**. Pull to refresh fetches the server list. Empty state "You have not run an audit yet".

### 4.5 Wiring
- Tasks tab (BottomNav) opens T-01 (currently placeholder); badge = tasks due today or overdue.
- SC-02 and D-01 task cards open T-02; "Start audit" in I-03 and the SC-01 list keep working and carry the task id.
- D-01 "My audits" card gains "See all" → A-07; the sign-out guard from M5 stays.
- Deep links (route params) `T-02 {kind, id}`, `A-07 {filter}`.
- After an audit is submitted or confirmed, T-01 and T-02 update at once (local), then settle with the server's status after upload.

## 5. Offline and sync
All of T-01, T-02 and A-07 read local data, so they work offline. The tasks stream (30-day window) is pulled with every sync (existing `sync/tasks`, extended). Starting a task offline needs its place downloaded: if the place is not on the handheld, T-02 says so and offers Download (online) or explains that the audit needs it. Actions never wait for the server; the audit upload is the existing ordered, resumable outbox job.

## 6. Build order (each step reported with test counts before the next)
1. Server: migration 0029 (task code, note, files link), extended tasks stream, `audit-sessions?mine=1`, re-audit confirmation, activity; tests.
2. Phone: schema index 4, `tasks/model.ts` with unit tests (tabs, counts, filters, grouping, calendar grid, local override).
3. `useTasks`, `actions`, `myAudits` with tests against a seeded database.
4. T-01 list, then calendar, then wiring of the tab and D-01.
5. T-02 audit layout, then the other four types.
6. A-07, then A-03.
7. Hardening, design comparison against the five PNGs with a written deviation list, docs (`HANDHELD-API.md`, build logs).

## 7. Testing
- **Server (real API):** section 2 list.
- **Phone engine (vitest):** every tab boundary (due yesterday, today, tomorrow, no date, finished 29 and 31 days ago), counts equal rows for every filter, grouping, month grid for months starting on each weekday and for leap February, local on-hold overriding the server status, de-duplication of My audits, dates in a non-UTC company time zone, 500-task performance (< 50 ms to build all tabs).
- **Number agreement:** T-01 counts equal D-01 cards (tasks, overdue) and the server's task list for the same user (automated check on the seeded data).
- **Simulator walk-through (you tap, I read):** T-01 each tab, each type chip, group by location, List ↔ Calendar, a day with several tasks; T-02 for an audit in each status; start an audit from a task (alert on iOS); A-07 each filter; offline (airplane mode) of all of these.
- **Failure paths:** task removed by sync while open, rejected audit comment very long, no tasks, 500 tasks, server error during refresh, expired session, large text, high contrast.

## 8. Hardening checklist
No hooks after early returns (the earlier source of two crashes); every list `keyExtractor` stable; no layout shift when counts change; double-tap on Start opens one audit; navigating back keeps the tab and filter; refresh while a sync runs does not start a second sync; no state update after unmount; error boundary around every screen (existing); nothing hard-coded (colours of types come from one table, wording from one file).

## 9. Known gaps declared now
- Tagging and Transfer flows (TA, TR) stay placeholders until their plans (question 1). Their tasks are listed, counted and openable.
- The design shows "Today 17:00" on a task; tasks have only a date in the server, so the phone shows "Today" (deviation, question 4).
- "Download this place" from T-02 uses the existing keep-offline feature (needs a connection).
- Barcode and QR reading (A-03) and everything under Start need a real scanner: "Built, not device-tested".
- Attachments that are not photos open on the web only (same as I-08).

## 10. Effort
Server 2/10, data layer and tests 3/10, T-01 2/10, T-02 1/10, A-03 and A-07 1/10, hardening and comparison 1/10. Order of value: T-01 and T-02 (everything starts here), then A-07, then A-03.

## 11. Definition of done
Every row of 4.1 to 4.4 works against the real server data with the five types present; counts agree across T-01, D-01 and the server; all new automated tests pass with the existing 163 mobile and the API suites; the simulator walk-through has no crash and no wrong number; the deviation list is written; nothing is committed without your word.

## 12. Questions (my recommendation first)
1. **Scope of "tasks".** Recommended: list all five types now, build the audit end to end, and open Tagging and Transfer into their placeholders until their own plans (TA and TR) are done. Alternative: include the full Tagging and Transfer flows in this milestone (about double the work).
2. **Task code and notes in the server.** Recommended: add `task_code`, `assigner_note` and attachments as in section 2 (needed for the T-02 design). Alternative: hide those lines and show the first 8 characters of the id.
3. **Web side of notes.** Recommended: add a note box and attach button to the web audit task screen so the phone has real data. Alternative: phone only; notes stay empty until the web does it.
4. **Due time.** Recommended: show only the date ("Today"), since tasks have no time. Alternative: add `due_time` to tasks and the web form.
5. **My audits source.** Recommended: the new `audit-sessions?mine=1` endpoint (90 days) merged with local sessions. Alternative: only local sessions and the 30-day task window (cheaper, but old audits vanish).
6. **Calendar.** Recommended: month view inside T-01 as designed, "Full calendar" opens the M7 placeholder. Alternative: build CA-01 to CA-04 now.
7. **Remember choices.** Recommended: remember List/Calendar and the last tab per person on the handheld. Alternative: always open on List and Today.
8. **Order.** Recommended: server, T-01, T-02, A-07, A-03.

## 13. Build log (December 2026)

**Server.** Migration 0058 (task code, assigner note, task files with row security). `sync/tasks` extended (section 2, items 1 to 4, 7 and 8). New `GET audit-sessions?mine=1&days=90` and `GET audit-tasks/:id/files/:fileId`. Re-audit confirmed: a rejected session puts the task into `re_audit` and a new session links to the same task (tested). Audit reads accept an optional `barcode`, stored in `scan_reads.barcode_value`. Web task screen: "Note for the counter" box and attachments (attach, open, remove). Tests: `handheld-tasks.test.ts` (4 new), `handheld-scan.test.ts` (barcode kept, too long refused).

**Phone data.** Schema index 4 (`scan_reads.barcode`, `my_audits`). `src/tasks/`: `model.ts` (rows for all five types, tabs, counts, grouping, month grid), `load.ts`, `myAudits.ts` (server list merged with this handheld, no duplicates), `actions.ts` (the table in 1.4), `useTasks.ts`, `prefs.ts` (List or Calendar, tab and grouping per person). Check-outs made on this handheld survive a tasks refresh while unsent. Tasks tab badge = due today plus late, worked out after each sync and whenever T-01 reads. My audits is cleared on sign-out so the next person never sees it. Audit engine: `markFoundByCode` (the read counts as the asset's own tag, kept with its code; works on the report too), `decisionOf`.

**Screens.** T-01 (list and month calendar, tabs with counts, type chips, group by location, pull to refresh, all empty and error states, virtualised list). T-02 (one layout per type; audit with progress and counts from this handheld when it has the session, facts, reviewer comment, note, attachments with photo viewer, activity, Find missing and Start / Continue / Open report / Start re-audit; "no longer assigned" state). A-07 (filters with counts, coloured cards, Open report, Continue, Start re-audit, pull to refresh). A-03 (opened by tapping a Missing or Found row in SC-03: facts, mark found by barcode or QR, signal finder, note). D-01 "My audits" gains "See all".

**Tests.** Mobile 185 (was 163): tabs at the day boundaries, local state winning, every action in 1.4, barcode label matching, remembered choices (bad data falls back), 500 tasks with counts equal to rows, mark found by code (also after a restart). API files run one at a time.

**Deviations, declared.**
- Due time: date only ("Today"), as agreed.
- A-03 photo is not built: the server has no place for a photo on an audit decision yet. The note is built: on a missing item, saving a note confirms it as missing with that note (the button says so); on a decided item it changes only the note. Found items have no decision, so no note.
- An untagged asset cannot be marked found by barcode in an audit: the server counts audits by tag reads. The screen explains this.
- SC-02 has no task cards to link, so it is unchanged. Starting from I-03 and SC-01 still carries the task.
- Notification deep links to T-02 and A-07 (item 9) wait for N-01 in M7.
- Tagging and Transfer open their TA-01, TR-02 and TR-03 placeholders, as agreed.
- Nothing that needs the scanner (Start, Continue, Find, barcode) is device-tested; iOS shows the "No scanner integrated" alert.
