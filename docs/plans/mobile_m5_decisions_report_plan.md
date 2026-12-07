# Mobile app: M5 Audit decisions and final report, implementation plan

Status (2026-12-07): **plan, waiting for your answers to section 12, then build.** Nothing in this plan is built yet. It is part 2 of M5; part 1 ([mobile_m5_scan_plan.md](mobile_m5_scan_plan.md)) built the engine, upload and reader driver, and SC-01 / SC-02.
Source of truth: [MOBILE_APP.md](../MOBILE_APP.md) §9.2 to §9.4 and §13, the designs `SC03-AuditScan`, `SC03-AuditScan-Live`, `SC03a-Missing`, `SC03b-Unknown-Existing`, `SC03c-Unknown-New`, `SC03d-FromLost`, `SC03e-Misplaced`, `SC10-AuditReport` in `docs/mobile/screenshots/` (sources in `docs/mobile/source/`), the server code in `apps/api/src/routes/handheld-audits.ts` and `lib/audit-engine.ts`, and what already exists: `src/scan/audit.ts` (engine and decisions), `upload.ts`, `submit.ts`, `controller.ts`.

## 0. What this part is, and what can be tested where

This part is everything a person does **with the result of an audit**: look at the five lists, decide each item, finish, read the report and submit.

| Part | Needs the scanner? | How it is tested here |
| --- | --- | --- |
| The decision sheets (SC-03a to SC-03e) and the report (SC-10) | **No.** They work on a saved session, not on a live read | Fully: engine tests, view-model tests, real-server tests, and the screens on the simulator with a **saved example session** (see section 9) |
| The audit screen they sit on (SC-03: ring, tabs, lists, buttons) | The live reading does; the lists and tabs do not | Layout and every state on the simulator through the same saved example session. The live ring and Start need the C72 |
| Upload and the server's result | No | Real API, as in part 1 |

So here, **everything except live tag reading can be exercised by tapping on the simulator**. That is why decisions and the report can honestly reach "built, tested, compared with the designs", where scanning stays "built, not device-tested".

One thing in this part changes what the web admin does, so read section 8 before answering the questions.

## 1. Scope: every screen, sheet and action

| ID | Piece | Design | Notes |
| --- | --- | --- | --- |
| SC-03 | Audit screen (host of everything below): header, ring, counters line, five status tabs with red pending badges, lists, bottom buttons | `SC03-AuditScan`, `-Live` | Built here, because the sheets open from it. Live reading wired through the part 1 controller |
| SC-03 · Found tab | List of found assets, newest first | Live | No decisions |
| SC-03 · Missing tab + SC-03a | Rows with **Find** and **Confirm**, header "N of M need action" and **Confirm all N** | `SC03a-Missing` | Find opens SC-08 for that asset |
| SC-03 · Unknown tab + SC-03b / SC-03c | One row per unknown tag; tapping opens the sheet | `SC03b`, `SC03c` | Existing asset, or new asset. Also **Report** and **Ignore** (§9.3 "not ours") |
| SC-03 · Misplaced tab + SC-03e | Row per asset read here but homed elsewhere | `SC03e` | Change department here, or keep home and flag to return |
| SC-03 · From lost tab + SC-03d | Row per asset that was lost and has now been read | `SC03d` | Mark Found or Misplaced, choose department |
| SC-10 | Audit report: banner, ring, numbers, per-status outcome, items still pending, note, tick, **Keep on hold**, **Confirm and submit** | `SC10-AuditReport` | Also the success, upload and error states after submit |
| — | "My audits" on D-01 and the sign-out guard | D-01, MO-06 | Opening an on-hold audit goes to SC-10; sign-out is blocked while one exists (the guard function; MO-06's screen is M11) |

Out of scope here: reading tags (part 1 controller), SC-04 to SC-08 screens themselves (later steps of M5), A-03 and the task screens (M6), the web reviewer screens.

## 2. Rules for the whole part

1. **Dynamic.** Every name, code, date, count, department, category and list comes from the saved session, the downloaded tables or the server. Nothing is typed in. The only fixed texts are the labels in the designs.
2. **Saved at once.** A decision is written to SQLite the moment it is chosen (already how `AuditSession.decide` works). Close the app on any sheet and nothing is lost.
3. **A decision always fits its item.** The allowed actions per result are the same table the server's database enforces; the engine refuses anything else (already built and tested).
4. **Submit is impossible while anything is pending or the tick is off.** Enforced in the engine (`canSubmit`), in the button state, and again by the server.
5. **No fake data in the app.** The example session used to check the screens exists only in development builds and every screen it feeds shows a "PREVIEW · example data" ribbon.
6. **No crash.** Every screen is inside the error boundary; every list handles 0 and 20,000 rows; a missing asset record (deleted since) shows "Asset no longer on this handheld" instead of failing; double taps do nothing the second time.
7. **Permissions.** Audit needs `audit.execute_handheld`. Linking a tag to an existing asset needs `tag.bind_handheld`. Creating an asset needs `asset.create`. Missing permissions hide that choice with the reason shown, never a dead button.
8. **Design match** with a written deviation list per screen (standing rule).

## 3. SC-03: the audit screen (host)

**Header:** back arrow, "Audit · {place}", sub "{parent place} · {expected} assets expected". Back while reading asks "Stop and leave? Your {N} tags are saved" with Pause, Leave, Stay. Scanner bar below as everywhere.

**Ring (one control):** states
- *Ready* (before the first Start): ring empty, "Start", "{expected} expected".
- *Scanning*: green arc = found ÷ expected, centre "{pct}%" and "{found} / {expected} found", pulsing edge.
- *Paused*: amber, "Paused", Resume.
- *Complete* (idle auto-complete, design `-Live`): yellow centre, "Complete" label, 97%, text "no new tags for N s".
- *Finished*: shows the final percentage, tap opens SC-10.
Tapping the ring starts, pauses or resumes. On a device without a scanner the ring shows the "No scanner integrated" alert (nothing else is disabled, so a saved audit can still be reviewed and decided).

**Line under the ring:** "{tags read} tags read · {reads per second}/s · {m:ss} · no new tags for {n} s". Reads per second is the last 5 seconds; "no new tags" appears after 5 seconds with none.

**Tabs:** Found, Missing, Unknown, Misplaced, From lost. Each shows its count and a red badge with the number **still needing a decision** (Found has no badge). A tab with 0 shows the count without a badge. The selected tab has the coloured border of its kind (green, red, purple, amber, teal).

**List header:** "{n} found · newest first", or for decision tabs "{pending} of {total} need action" in the tab's colour, plus "Confirm all {pending}" on Missing. When everything in a tab is decided: "All {total} done ✓".

**Rows** (fixed height, FlatList with 100-row pages as in M4, memoised; 20,000 rows tested):
- Found: name, "{code} · {location} · {just now / 2 min ago}"; the newest row is tinted green for 3 seconds.
- Missing: name, "{code} · last seen {date}" (from the asset's last-seen date; "never seen" if none), **Find** (outline), **Confirm** (red). Decided: "Confirmed missing ✓" with the Confirm button replaced by **Undo**.
- Unknown: "New tag · E280 1160 …9A1C" (first four and last four hex digits), "read {time} · signal {strength bars}", chevron. Decided: "Linked to AST-000519 ✓" / "New asset AST-… created ✓" / "Reported ✓" / "Ignored ✓".
- Misplaced: name, "{code} · home {home place}"; decided: "Moved to {place} ✓" / "Flag to return ✓".
- From lost: name, "{code} · lost since {date}"; decided: "Marked found ✓" / "Marked misplaced ✓".
Tapping a decided row reopens its sheet so the decision can be changed (allowed until the report is submitted).

**Bottom buttons:** while scanning: **Pause** (dark) and **Finish audit** (green). When paused, complete or on a decision tab: **Keep scanning** (blue) and **Finish audit**. **Finish audit** with items still unseen asks once: "{n} expected assets have not been seen. They will count as Missing. Finish?" then goes to SC-10.

**Dynamic details:** place name, expected count, all numbers, times and lists from the session; the idle limit from `auditAutoCompleteIdleSeconds`; the reading power and mode from the device settings.

## 4. The decision sheets (every field, option and rule)

All sheets are bottom sheets over SC-03 with the grabber, a small coloured title word (UNKNOWN TAG, FOUND FROM LOST, MISPLACED), the item name, a close button, and one big action button. Closing without pressing the button changes nothing.

### SC-03a Missing (no sheet: the row buttons)
- **Confirm:** marks that one asset `confirmed_missing`; the row turns to "Confirmed missing ✓". **Confirm all {n}:** asks "Confirm all {n} as missing?" (shows the number and place), then applies to every undecided missing item in one transaction. The count on the button is the undecided count, so it falls as items are decided.
- **Find:** opens SC-08 for that asset (alert on iOS, as everywhere). Returning to SC-03 keeps the tab and scroll position. If SC-08 reports "I found it", the asset is read as found by the same path as a scan (see section 6).
- **Undo:** removes the decision.
- A missing item that is **read later** leaves the Missing tab (engine already does this); its decision, if any, is discarded and the number of discarded decisions is shown once ("1 item you confirmed was then found").

### SC-03b Unknown tag, existing asset
- Title "New tag · {first 4}{second 4} …{last 4}", sub "Not linked to any asset in the register". Radio **An existing asset** (selected) / **A new asset**.
- **Pick the asset:** list of assets on this handheld that have **no tag** (`tag_state = not_tagged` and no active tag). Order: assets whose home is inside this place first, then the rest; within each, by name. A search box (name, code, serial) sits above the list. Each row: "Link to {code} · {name}", sub "Untagged · {location}". 50 rows at a time, "Show more".
- The button **Assign tag** is disabled until one is chosen. It saves `linked_existing_asset` with that asset.
- Hidden with the reason "Your role cannot link tags on a handheld" if `tag.bind_handheld` is missing. The tag is then offered only Report and Ignore.
- An asset already linked to another unknown tag in this audit is shown as taken and cannot be picked twice.
- Empty state: "No untagged assets on this handheld. Download the place or choose A new asset."

### SC-03c Unknown tag, new asset
- Radio **A new asset**. Fields: **Asset name** (text, required, 1 to 200 characters, trimmed), **Category** (chips from the downloaded categories in the company's order; if more than six, the first six and **More** opening a searchable list), **Sub-category** (shown only when the chosen category has some), **Department** (radio list: this place, "Scanning now"; then its siblings; then **Choose another place** opening the SC-02 place search). Note under category: "Gets the next asset ID. Other details can be completed on the web admin."
- Button **Create asset and assign tag** disabled until name and category are set. It saves `created_new_asset` with the name, category and department.
- Hidden with the reason when `asset.create` is missing.
- Validation messages appear under the field: "Give the asset a name", "Choose a category". The keyboard never hides the button (sheet scrolls).
- Nothing is created on the server until the report is submitted; the new asset's code is shown on the report as "New asset (code is given on upload)".

### SC-03d From lost
- Title "{asset name} · {code}", sub "Lost since {date} · home {home place}" (from the missing case).
- **Mark it as:** **Found** ("It belongs here now") / **Misplaced** ("Recovered, but it belongs somewhere else").
- **Set its department to:** radio list: this place ("Scanning now"), its home place, then recent places, then **Choose another place**.
- Button text follows the choices: "Mark found · {place}" or "Mark misplaced · {place}". Saves `marked_found` / `marked_misplaced` with the department.

### SC-03e Misplaced
- Title "{asset name} · {code}", sub "Home: {home place}".
- **Department:** radio list: **this place** ("Scanning now · move it here", default), **its home** ("Its home · keep and flag to return"), then **Choose another place**.
- Button "Change department to {place}" for a move; "Keep in {home} and flag to return" when the home is chosen. Saves `department_changed` (with the place) or `flagged_to_return`.
- The company's misplaced rule (`misplacedAction`: flag only, move automatically, ignore) is shown as a small hint line when it would override the choice (for example "Your company moves misplaced assets automatically after approval").

### Unknown tag, not ours (from SC-03 and SC-07)
- Two small buttons in the unknown sheet footer: **Report to office** (`reported`, adds a note field) and **Ignore** (`ignored`). Both leave the tag in the unknown list on the web with its status.

## 5. SC-10: the audit report

**Opens from:** Finish audit; "My audits" on D-01 for an on-hold audit; the Keep-on-hold path. A paused or scanning audit cannot open it.

**Contents, top to bottom**
1. Amber strip: "Not submitted yet · the audit stays on hold until you confirm". After submit it becomes a green "Submitted" strip.
2. Header: "Audit report", "{place} · {Thu 3 Dec 2026}" (finish date in the company's time zone and date format).
3. Summary card: ring with the percentage, "{found} of {expected} found", "{tags read} tags read · {m:ss} scanning", "{your name} · {handheld name}".
4. Result list, one row per kind with its coloured dot, count and a one-line outcome built from the decisions:
   - Found · 950: "Confirmed in this department".
   - Missing · 30: "All 30 confirmed missing", or "28 confirmed missing · 2 reported" when mixed.
   - Unknown tags · 10: "6 assigned to existing assets · 4 new assets created" (plus "· 1 reported · 1 ignored" when present).
   - Misplaced · 5: "3 moved to {place} · 2 flagged to return".
   - Found from lost · 8: "6 found here · 2 misplaced elsewhere".
   A tick appears when every item of that kind is decided, a red "{n} need action" with a chevron when not; tapping goes back to that tab on SC-03. A kind with 0 items shows "None" and is dimmed.
5. **Note for the reviewer** (optional, up to 1,000 characters, counter shown at 900).
6. **"I confirm this report is correct"** checkbox.
7. Buttons: **Keep on hold** (outline, amber text) and **Confirm and submit** (green; disabled-looking until zero pending and the tick; pressing while disabled explains why: "{n} items still need a decision" or "Tick the box to confirm").

**After Confirm and submit**
- The audit is queued (already built: `submitAudit`). The screen shows "Submitted on this handheld. Uploading…", then "Uploaded ✓ · waiting for review" when the server answers, or "Saved. It will upload when you are online" with the outbox count. Never a spinner that cannot end: a failure shows the server's reason and **Try again** / **Keep on hold** is not available (it is submitted locally; the web shows it as submitted once it arrives).
- If the server says some items still need a decision (it sees a tag differently), the screen shows the server's counts next to the phone's, the difference in plain words, and what to do ("Open it on the web" or "Reopen on the handheld" if allowed). It never hides the difference.
- A short line: "Changes to assets (moves, missing cases) are applied when a reviewer approves." (see section 8).
- **Done** returns to D-01.

**Keep on hold:** returns to D-01. The audit appears under "My audits" with "On hold · {n} to decide". Sign-out and Switch branch are blocked while one exists, with the reason.

**Reopen:** from the report a person can go back to SC-03 ("Keep scanning" / edit decisions) until submit. Reopening sets the session to Paused (already built: `reopen`).

## 6. Data and engine changes

| Change | Where | Why |
| --- | --- | --- |
| Drop a decision whose item no longer qualifies (a missing asset read later, a misplaced one reclassified) and count how many were dropped | `AuditSession.ingest` | Avoid sending a stale decision; tell the person |
| `found` marks from outside the scan: "I found it" from SC-08 and "mark found by barcode" call one `ingestFoundMark(assetId)` that records a read without an EPC and flags the source | `AuditSession` | Find → found flow without a special case in the upload |
| `summary()`: the per-kind outcome lines and pending list used by SC-10, pure and tested | `src/scan/report.ts` (new) | One place for the wording and numbers |
| `candidatesForLink(db, session, query)`: untagged assets, here first, minus those already linked in this audit | `src/scan/candidates.ts` (new) | SC-03b list |
| `departmentOptions(session, item)`: this place, home, siblings, recents, deduplicated, in the shown order | `src/scan/departments.ts` (new) | SC-03c / d / e lists |
| Item display data: asset name, code, last seen, home place, lost-since date, resolved from the local tables with a fallback for missing records | `src/scan/items.ts` (new) | One query for rows, not one per row |
| Session list for D-01 "My audits" and the sign-out guard | `src/scan/sessions.ts` (new) | On-hold audits survive restarts |
| Upload: a decision on a **missing** item for an asset the server reads as found, or the reverse, is reported back as a difference, not silently dropped | `upload.ts` | Local vs server honesty |

## 7. Server work (small, all with API tests)

| Change | Reason |
| --- | --- |
| `GET /audit-sessions/:id/results` already returns each result row; add the asset code/name and the tag's EPC so the web and tests can compare per item | Per-item comparison test |
| `resolve`: when an **unknown** tag is **ignored**, set `unknown_tags.status = 'ignored'`; when **reported**, keep it open and store the note | §9.3 "creates an unknown_tags row"; today nothing is recorded beyond the action |
| `resolve`: accept an optional `note` per item | Report note on "reported" |
| `marked_found` with a department other than the asset's current one: **move on approval**, like `department_changed` (see question 1) | The design offers a department under Found |
| A test that exercises **every action** through upload and then approval, and checks the asset and the missing case afterwards | Web parity |

## 8. What really happens to the assets, and when

Taken from `audit-engine.ts` (approval) and the reads route; this is what the plan relies on and what the web "Audit result" page already shows:
- **At upload (reads):** a lost asset that is read is recovered at once if the company setting `autoRecoverFromAudit` is on; sightings are recorded.
- **At submit:** nothing changes in the asset register. The audit becomes "Submitted" and waits for a reviewer.
- **At approval by a reviewer:** found and found-from-lost assets get last audited and last seen; **Department changed** and **marked misplaced** assets are **moved**; confirmed-missing assets get a **missing case** (the reviewer can change that to watchlist or re-audit); the company rule `misplacedAction` may move or ignore misplaced assets.
- A person who counted an audit **cannot approve it** (server rule).

So the handheld records **decisions**; it does not change the register by itself. The report and success screens say so in one line (section 5). The pack's wording "creates or updates a missing_case" at Confirm is therefore applied at approval, as the web does. I will keep the web behaviour so the two never disagree.

## 9. Build steps (each ends with tests green; screens also get a simulator check)

1. **Confirm facts** (read, no code): `resolve` edge cases (already decided, wrong kind), approval effects per action, categories and sub-categories available offline, `tag_state` values, department data, the company's `misplacedAction`.
2. **Server changes** (section 7) with API tests; the all-actions upload-then-approve test.
3. **Engine and helpers** (section 6): orphan decisions, found-mark, summary, candidates, departments, items, sessions list. Unit tests for each, including the odd cases.
4. **Development-only saved example session** (a function that writes a complete example audit into SQLite: 980 expected, 950 found, 30 missing, 10 unknown, 5 misplaced, 8 from lost, like the designs; never in a release build; checked by a test that the production bundle does not contain it). Reached from the existing developer index, every screen it feeds shows the "PREVIEW" ribbon.
5. **SC-03 host** (ring, line, tabs, lists, bottom buttons) with all states; the live part is connected to the part 1 controller.
6. **Sheets SC-03b, c, d, e and the Missing row actions**, then **Report / Ignore**.
7. **SC-10** with every state (pending, ready, submitting, uploaded, offline, server difference, error).
8. **D-01 "My audits"** entry and the sign-out guard function.
9. **Hardening:** error boundaries, double-tap guards, keyboard in sheets, large text, high contrast, small and large phones, rotation, 20,000-row lists, memory.
10. **Design comparison** against the eight PNGs and sources, written deviations, fixes, then your tap-through with screenshots.
11. **Docs:** HANDHELD-API additions, this plan's status, and the device test sheet (the audit steps of §13 tests 2, 5, 6).

## 10. Test plan (what "tested, no crashes, no bugs" means here)

**Automated, on every change**
| Layer | What is tested |
| --- | --- |
| Engine | Every action × every kind (allowed and refused), undo, decide-all counts, orphan decisions dropped and counted, found-mark path, pending counts equal tab badges, `canSubmit` truth table (status × tick × pending), reopen then finish again |
| Summary and report | The outcome sentence for every mix (none, all one action, mixed, zero items, 1 item "1 asset" vs "2 assets"), the pending list per kind, date and duration in the company time zone, percentages with 0 expected, rounding |
| Candidates and departments | Untagged assets ranked here-first, search by name/code/serial with accents and wildcards (`%`, `_`), exclusion of ones already linked, 20,000 assets under 100 ms, duplicate places removed, order exactly as shown |
| View models of each sheet | Button label and enabled state for every choice; validation text; permission-hidden options; default selections |
| Upload | Every action reaches the server correctly, in order, with the right ids and department; resume after a drop at each step; new asset before the decision that names it; a repeat upload creates nothing twice |
| **Real server, every action** | Upload a session containing one of each action, approve it as another user, and check the register: tag bound to the linked asset, new asset created with its tag, found-from-lost recovered, misplaced moved or flagged, confirmed-missing case opened, ignored/reported unknown tag status, counts equal the phone's |
| API | New and changed routes: tenant isolation, scope, permission, idempotency, limits, error shapes |
| Types and bundle | `tsc` clean in both apps; production bundle contains no preview code |

**On the simulator with the example session (you tap, I compare):** every tab with 0, 1, many, and 20,000 rows; every sheet with each option; every disabled and error state; Confirm all; undo; change a decision; finish; every SC-10 state; keep on hold and resume; sign-out guard; large text; high contrast; offline; long names; very long EPC prefixes; right-to-left text in a name does not break the row.

**Performance (logged):** open a 20,000-item tab under 300 ms; a decision applies under 50 ms; Confirm all on 20,000 under 1 s; SC-10 builds under 200 ms.

**On the C72 (still "not device-tested" until run):** ring Start / Pause / Resume with the trigger, live counts while reading, idle auto-complete, Find → SC-08 → found, kill and resume mid-audit, flight-mode audit and later upload, and the audit steps of §13 tests 2, 5 and 6.

## 11. Known gaps and deviations to expect (declared now)
- **"Printed tag TG-004218"** (`SC03c`): the server has no printed-tag stream for unknown reads, so the title is always "New tag · {EPC}".
- **Sub-category** appears only when the category has some; the design shows none.
- **Search box** in SC-03b and the "Choose another place" rows are additions the design does not show, needed so a long list is usable.
- **Undo / change decision** after the fact is an addition (the design does not show decided rows).
- **Ring Start and live reading** cannot be checked on iOS; they are checked on the C72.
- **FlatList** instead of FlashList (same as M4).
- **Date wording** follows the company's date format, not the fixed "3 Dec 2026" of the sample.

## 12. Questions for you
1. **Found with a different department (SC03d).** The design lets the person pick a department even when marking an asset Found, but the server only moves an asset on Misplaced. Recommended: Found with another department also **moves it on approval** (small server change, tested). The alternative is to hide the list for Found.
2. **Deciding Missing before Finish.** The design shows "Confirm all 30" before the audit is finished. Recommended: allowed at any time; an item read later drops its decision and the person is told. The alternative is to enable Confirm only after Finish.
3. **Unknown tag title.** Always "New tag · {EPC}" (no printed-tag id exists). OK?
4. **Changing a decision** until submit (tap a decided row). Recommended: yes.
5. **After submit** the success screen says changes apply when a reviewer approves, and **Done** returns to D-01. OK?
6. **Example session for checking screens** (development builds only, with a "PREVIEW" ribbon). Recommended: yes. Without it, SC-03 and SC-10 can only be seen on the C72.
7. **Report / Ignore for unknown tags** are included in the unknown sheet (small buttons). OK, or leave them to SC-07?

My recommendation for all seven: as written. Say "go" and I start with step 1.
