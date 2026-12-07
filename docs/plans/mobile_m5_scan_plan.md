# Mobile app: M5 Scan implementation plan

Status (2026-12-07): **building.** Steps 1 to 5 and the JS half of step 6 are done and tested (server routes, local schema, audit engine, upload through the outbox, reader driver and scan controller, with a local-vs-server count test). **Not yet built:** the six scan screens and sheets, the developer preview, the Android native module and first Android build, the sounds, and the design comparison. Nothing is device-tested. Changes against the first draft are listed in section 15.
Source of truth: [MOBILE_APP.md](../mobile/MOBILE_APP.md) (§5.3 trigger, §5.4 sounds, §6 reader, §7.3 outbox, §9 audit scan logic, §10 M5, §13 acceptance tests), the screens `SC01` to `SC10` (with `SC03a` to `SC03e`, `SC03-AuditScan-Live` and `SC04-AssignScan-Live`) in `docs/mobile/screenshots/` and `docs/mobile/source/`, the server contract in [HANDHELD-API.md](../HANDHELD-API.md), and the finished M3 and M4 work ([mobile_m3_dashboard_plan.md](mobile_m3_dashboard_plan.md), [mobile_m4_inventory_plan.md](mobile_m4_inventory_plan.md)).

## 0. Read this first: what M5 needs that nothing before it did

M3 and M4 only read and show data, so the iOS simulator could check almost all of it. **M5 reads RFID tags.** That changes what can be tested here.

| Thing | On this laptop (iOS simulator) | Needs the Chainway C72 / C66 |
| --- | --- | --- |
| Screens SC-01, SC-02 (choose what and where) | Fully checkable | The trigger and "scan location tag" |
| Scan engine rules (classify, count, pause, resume, finish, decisions, report) | Fully testable with **automated tests** that feed the engine scripted tag reads (the test feed exists only inside test files, never in the app) | Real read speed, real RSSI, real duplicates |
| Screens SC-03 to SC-10 | Built and checkable **in a developer-only preview** (section 9), clearly labelled, with fixed example data. The real app still shows "No scanner integrated" | Everything about reading, sound, vibration, trigger, signal meter |
| Upload and server result | Fully testable against the real API | Same |
| Audit of ~1,000 assets, 300 tags/s, no freeze, no double beeps, kill and resume | Not possible | **Acceptance tests 2, 3, 5 of MOBILE_APP.md §13** |

So the honest statement at the end of M5 will be: **"Built; engine and upload tested to the server; screens compared with the designs in the preview; scanning, sounds and trigger Built, not device-tested."** Nothing in M5 can be called "Done" until the C72 runs the §13 tests. The plan below makes the device day as short as possible: everything that can fail without hardware is already proven.

M5 also contains the work the MOBILE_APP.md calls **P2 (the reader layer)** and the part of **P3 (outbox)** that the scan screens need. They are built here, first, because every scan screen sits on them.

## 1. Scope: every screen, sheet and engine

| ID | Screen | Design | Needs scanner? |
| --- | --- | --- | --- |
| SC-01 | Scan hub: purpose (Audit / Assign tags), place, Next button, tools Look up, Find asset | SC01 | Only the trigger and the tools |
| SC-02 | Choose location: search, scan location tag, task locations, recent, browse | SC02 | Only "Scan loc. tag" |
| SC-03 | Audit scan: ring + Start, Pause / Resume, tabs Found, Missing, Unknown, Misplaced, From lost | SC03, SC03-Live | Yes |
| SC-03a | Missing sheet: Find, Confirm, Confirm all | SC03a | No (logic) |
| SC-03b | Unknown, existing asset: pick an untagged asset | SC03b | No |
| SC-03c | Unknown, new asset: name, category, department, create | SC03c | No |
| SC-03d | From lost: mark found or misplaced, department | SC03d | No |
| SC-03e | Misplaced: change department here, or flag to return | SC03e | No |
| SC-04 | Assign tags: queue, "hold one tag", Assigned / Still to tag / Skipped / Problems | SC04, SC04-Live | Yes |
| SC-05 | Tag read: asset card, home vs read-in place, Locate, Move here, Replace tag, Report issue | SC05 | Yes |
| SC-06 | Several tags read: nearest first, lower power | SC06 | Yes |
| SC-07 | Unknown tag: bind, report, ignore | SC07 | Yes (comes from a read) |
| SC-08 | Signal finder: one asset or the missing list, ring, beeps, "I found it" / "Not found here" | SC08 | Yes |
| SC-09 | Write tag | SC09 | **Removed** (decision: factory-encoded tags, the app never writes an EPC) |
| SC-10 | Audit report: numbers, per-status result, note, "I confirm", Confirm and submit / Keep on hold | SC10 | No (logic) |
| — | Reader layer (P2): native Chainway module, JS driver, status, trigger, sounds, vibration | G04, SD02 to SD05 | Yes |
| — | Scan engines: audit session, assign session, finder, lookup, with save-as-you-go and resume | — | Tested without hardware |
| — | Outbox kinds `scan_session`, `tag_bind`, `asset_create`, `unknown_report`, `found_mark`, `watchlist_hit` and their upload | — | No |

SD-02 to SD-05 (reader panel, reader check, scanner settings, troubleshooting) belong to M2 and are **not** part of this plan. M5 only needs the reader layer they sit on, and the status bar already built.

## 2. Rules for the whole module

1. **Dynamic.** Locations, counts, expected lists, names, departments, categories, power, read mode, idle time, sounds and limits come from local data or server settings. The only fixed values are the ones the pack fixes (the §5.4 sound table, the §9.2 classification order, the Chainway trigger code from your SDK project).
2. **Local first and never lose a read.** A session is saved after every 100 ms batch (one SQLite transaction). Kill the app, lose power or lock: reopening resumes with the same counts (acceptance test 5). The upload only starts after Finish.
3. **No fake data in the app.** iOS and any non-Chainway device: every scan action shows "No scanner integrated" and does nothing. The test feed is in `tests/` only. The developer preview (section 9) is compiled only into development builds and every screen in it shows a "PREVIEW · example data" ribbon.
4. **One sound per tag.** The same EPC never beeps twice in a session. Sounds cannot be fully muted while an audit runs (§5.4).
5. **The reader never runs when it should not.** Stop on screen blur, background, lock, sign-out, wipe, overheating, disconnect (§6.2).
6. **Permissions.** Audit needs `audit.execute_handheld`; tag assignment needs `tag.bind_handheld`; Move and Check out follow M4. A missing permission hides the purpose card with the reason shown, not a dead button.
7. **No crash is acceptable.** Each screen sits in the error boundary built in M4; the engine never throws into the UI (every failure becomes a state: "Scanner disconnected", "Could not save, tap to retry"); every list handles 0 and 20,000 rows.
8. **Design match** with a written deviation list per screen (standing rule).

## 3. How the audit works (from §9, made precise)

### 3.1 Start (SC-01 → SC-02 → SC-03)
1. Purpose: Audit or Assign tags (only those the person may do; if the person has an assigned task of that kind, its place is pre-selected).
2. Place: task places first, then recent (last 5 places scanned, from local `scan_sessions`), then search, then "scan the location tag" (matched to `locations.location_tag_epc`, already downloaded) or browse the tree (reuses I-02's tree).
3. **Offline flag per place:** "Offline ✓" when its assets are downloaded, "Online only" when not. A place that is not downloaded **cannot** be audited offline: the Start button explains "Download this place first" and offers the download (M4's `setLocationOffline`).
4. The Next button shows purpose, place and expected count, as designed.
5. Start creates the local session: `client_session_id`, location, `location_path`, **expected snapshot** (the ids and EPCs of the assets whose home is in that place's subtree, frozen at start so later syncs cannot change the count), power and read mode from the device settings, `status = scanning`.

### 3.2 Reading (SC-03)
- Reader batches every 100 ms. For each EPC **first seen in this session**, classify in this order (§9.2):
  1. a **location tag** → ignored in counts, may confirm the place;
  2. no active tag record and the EPC is a **known printed tag** → `not_assigned`;
  3. no active tag record → `unknown`;
  4. the asset has an **open missing case** → `found_from_lost`;
  5. the asset's home place is inside the scanned place → `found`;
  6. otherwise → `misplaced` (with its home place).
- Later sightings only add to the read count and keep the best RSSI.
- Live numbers: found, expected, % = found ÷ expected, tags read, reads per second, time scanning, "no new tags for N s".
- **Idle auto-complete:** after the company's `auditAutoCompleteIdleSeconds` with no new tag, the ring says "Complete" (as in SC03-Live) and pauses the reader; the person still has to press Finish.
- Pause / Resume stops and restarts reading; paused time is excluded from the duration.
- Tabs show their list newest first and a red badge with their share of pending decisions.

### 3.3 Decisions (sheets)
Exactly the table in §9.3: Missing (confirm / confirm all / find), Unknown existing (link to an untagged asset), Unknown new (create asset), From lost (found or misplaced, department), Misplaced (change department / flag to return), Unknown not ours (report / ignore). Each decision is saved locally at once and counts down `pending_action_count`.

### 3.4 Finish, report, submit (SC-10)
Finish stops the reader, turns every expected-but-not-found asset into `missing`, sets duration and `on_hold`. The report shows the counts and per-status outcomes, items still needing a decision (each links back to its tab), a note, and the tick. **Confirm and submit is enabled only with 0 pending and the tick set.** Keep on hold leaves it on D-01 ("My audits") and blocks sign-out until resolved.

### 3.5 Offline classification is provisional, the server is the judge
The handheld only holds assets and tags of downloaded places. A tag of an asset whose home is in a place **not** downloaded cannot be recognised offline and will show as Unknown. The server re-classifies every EPC on upload and is authoritative; the handheld then shows any differences on the result. This is why SC-01 insists on downloaded places and why the plan includes a **local-vs-server comparison test** (section 10). A decision made on a provisional "Unknown" that the server turns into "Misplaced" is kept as a note on the item, not lost.

### 3.6 Assign tags (SC-04)
Tags are **factory-encoded** (decision O4/O8): nothing is written. The queue is the assets that need a tag at the chosen place (or the job's items). Each trigger pull reads **one** tag; if it is blank (not known), it is bound to the current asset (`bind_method` scan_to_bind / guided_queue); if it is already used, it is a **Problem** (tag already used, wrong tag type, weak read). Skip, Pause, Finish, summary counts as in SC04-Live. TA-01 to TA-06 (scope, method, problem, summary, replace) are M6 and reuse this engine.

### 3.7 Lookup, several, unknown, finder
- **SC-05** a single read of a tag or barcode: asset card, home vs read-in place, last seen, custodian, EPC, with the five actions of I-08 (shared code).
- **SC-06** when one trigger pull reads several tags: nearest first by RSSI with strength bars, pick one, or "Read at N dBm" (lowers power temporarily, restores it after).
- **SC-07** an unknown tag: Bind to an untagged asset, Report unknown tag (`unknown_tags`), Ignore.
- **SC-08** the finder: target EPC(s) (one asset, or the missing list), ring and % follow the RSSI (smoothed), beeps faster when closer, "Preview farther / closer" buttons, Sound on/off, "I found it" (found mark) and "Not found here" (sighting, no mark). Missing-list mode lists the places and shows which are found.

## 4. The reader layer (P2) built inside M5

| Part | Detail |
| --- | --- |
| **Native module** | `RfidHalModule`, `ChainwayC72Strategy`, `RfidDeviceStrategy` copied from `~/RFIDSaaS/RFIDSaaS/native/chainway-c72/` with their SHA-256, adapted to the §6.1 contract: `init`, `free`, `status`, `setPower`, `setSession`, `setTarget`, `startInventory(mode)`, `stopInventory`, `readTid`, `verify`, `Barcode.scan`; events `reader.tags` (100 ms batches grouped by EPC), `reader.trigger`, `reader.status` (on change and every 30 s), `reader.error`. `writeEpc` and `lock` are **not** exposed (no writing, no locking). Libraries `DeviceAPI_ver20250209_release.aar` and `RfidAPI_V1_0_24.jar` go in `apps/mobile/android/app/libs`. |
| **JS driver** | `ChainwayReader` implements `ReaderDriver` (extended with the §6.1 methods); `src/reader/index.ts` picks it when the native module exists, else `NoScannerReader`. The existing `useReaderStatus` and status bar keep working. |
| **Trigger** | Native key codes stay in the module (293 verified in your project, logged on first run per model). JS `useTrigger(handler)` applies the §5.3 table per screen and is off on sign-in, lock and blocked screens (badge scan on Sign in excepted). Hold or toggle mode from scanner settings (stored locally until M2 builds SD-04). |
| **Sounds and vibration** | Six short tones from the §5.4 table, **generated once at build time as WAV files** (no copyrighted audio), played natively (`expo-audio`) with `expo-haptics` for the buzz patterns. Volume and vibration on/off from app settings; the audit minimum volume rule enforced. `barcodebeep.ogg` from your SDK project is used for the barcode result. |
| **Lifecycle** | `init` after sign-in, `stopInventory` on blur, `free` on lock, sign-out, background and wipe, `init` again on return, auto-stop on critical temperature, "Scanner disconnected" with Reconnect. Already wired points: the lock screen and wipe steps call a single `releaseReader()`. |
| **Android build** | JDK 17 at `~/.jdks/jdk-17.0.21.1+2/Contents/Home` (already installed). First Android build and an APK for the C72. The API must listen on the network (`HOST=0.0.0.0`) and `HANDHELD_SERVER_URL` set, as in the main plan. |

## 5. Data: local tables, server routes, outbox

### 5.1 Local database (migration 3, additive)
`scan_sessions` (header: id, purpose, location, path, task, expected snapshot count, power, mode, status, started, finished, duration, paused total, counts, note), `scan_expected` (session id, asset id, epc, home place, found flag), `scan_reads` (session id, epc, first seen, last seen, best RSSI, count, classification, asset id, home place), `audit_results` (session id, result, asset or EPC, decision, linked asset, action place, decided at), `assign_items` (queue and outcome per asset), `unknown_tags` (reports), plus `printed_tags` (EPCs of printed, not yet bound labels for `not_assigned`; see 5.2). All carry the session id so a session can be deleted as a unit after upload and after a retention period.

### 5.2 Server work
The existing handheld routes already cover a good part (`audit-tasks`, `audit-tasks/:id/expected`, `audit-sessions` with `clientSessionId` idempotent start, `reads`, `finish`, `resolve`, `confirm`, `abandon`, `tags/bind`, `tags/replace`, `watchlist`, `sightings`). The plan adds only what is missing:

| Addition | Why |
| --- | --- |
| Check and test that **`reads` is safe to send twice** and that a whole offline session replays correctly in order (start → reads → finish → resolve → confirm) | Upload of an offline session; acceptance test 6 |
| `GET sync/printed-tags` (cursor stream: EPCs of printed labels not yet bound, for the branch) | Offline `not_assigned` classification |
| `POST asset-create-from-tag` (name, category, sub-category, department, EPC, `clientRef`) | SC-03c "A new asset"; idempotent; writes history; next asset code from numbering |
| `POST unknown-tags` (EPC, place, RSSI, `clientRef`) | SC-07 report |
| `GET sync/location-tags` or `location_tag_epc` already in `sync/locations` | Scan-the-location-tag in SC-02 (the field is already downloaded; verified in step 1) |
| A **session result** answer after upload: the server's final counts per status, to compare with the handheld's | Section 3.5 and the comparison test |
| An **offline upload order guard** and per-item result (`applied`, `rejected` with reason, `conflict`) wrapped around these calls | §7.3; kept small: the outbox sends the calls in order and records each result |

`POST /sync/batches` from the pack is **not** built: the outbox replays the existing idempotent routes in the required order. This is smaller, already tested, and gives the same guarantees. Say if you prefer the single batch route.

### 5.3 Outbox
Kinds added: `scan_session` (one row per session; its upload is the ordered sequence above), `tag_bind`, `asset_create`, `unknown_report`, `found_mark`, `watchlist_hit`. First-in-first-out per entity; a created asset goes before the tag bind that uses it; backoff 30 s, 1 min, 2 min up to 15 min; the "waiting" count on the shell; Sign out and Switch branch blocked while rows wait or an audit is on hold (MO-06, MO-02 are M11; the guard function is built here).

## 6. Mobile code layout
`src/reader/` (driver, `ChainwayReader`, sounds, haptics, trigger), `src/scan/` (pure engine: `classify.ts`, `session.ts`, `decisions.ts`, `report.ts`, `assign.ts`, `finder.ts`, `persist.ts`, `upload.ts`), `src/screens/scan/` (SC-01 … SC-10 and sheets), `src/outbox/` (extended), `android/` (native), `tests/` (engine, upload, feed). Engines are plain TypeScript with no React or native imports, so they run in tests exactly as on the device.

## 7. Build steps (each ends with tests green; screens also get a preview check)

1. **Confirm facts** (read, no code): server idempotency of `reads` and session replay; `location_tag_epc` in the download; what `tags/bind` needs (job or not); permission names; Chainway module API against the SDK version; which printed-tag source feeds `not_assigned`.
2. **Server additions** (5.2) with API tests, including the replay-twice tests.
3. **Local schema** (migration 3) and **persistence layer** with tests on SQLite.
4. **Classification and session engine** (3.1 to 3.4): pure functions and the reducer, with a scripted feed; tests for every rule and every edge (section 10).
5. **Decisions, report and submit rules** (3.3, 3.4) and the `scan_session` outbox upload; local-vs-server comparison test against the real API.
6. **Reader layer** (section 4): JS contract and driver, `NoScannerReader` updated, sounds and haptics, trigger hook, Android native module and first Android build. Unit tests for batching, de-duplication, the sound rules and the trigger table with a fake native module.
7. **SC-01 and SC-02**, checked on the iOS simulator against the designs (they do not read tags).
8. **SC-03 with its five sheets and SC-10**, then the preview check against `SC03*`, `SC10`.
9. **SC-04** assign engine and screen (+ preview).
10. **SC-05, SC-06, SC-07**, then **SC-08** finder (signal smoothing, beep rate curve) (+ preview).
11. **Hardening:** error boundary on every screen, lifecycle rules, low-battery and overheating states, large text and high contrast, rotation-safe, memory over a 20,000-asset expected list, no console errors.
12. **Design comparison** of every screen and sheet with its PNG and source, written deviations, fixes.
13. **Docs and report:** HANDHELD-API additions, this plan's status, the device test sheet (the §13 tests 2, 3, 5, 6 as a printable list for the C72), the honest status table.

## 8. Offline and failure behaviour
- **No connection:** everything works; the session uploads later. A banner shows "Waiting to send".
- **Offline longer than the limit** (default 72 h): scanning blocked with S-07 C (already built).
- **Battery low / critical:** warning at the shell; a critical battery pauses and saves the session.
- **Reader drops mid-scan:** the session is saved, the screen shows "Scanner disconnected · Reconnect"; reads already counted stay.
- **Task changed or cancelled on the server while scanning:** the upload reports it; the session is kept as `rejected` with the reason and the counts, never silently dropped.
- **App update during a session:** not installed while a session is open (M2/MO-04 rule, noted).

## 9. Developer preview (so the screens can be checked without a scanner)
A developer-only list (extends the existing `DevIndexScreen`) opens SC-03, SC-03a to SC-03e, SC-04, SC-05, SC-06, SC-07, SC-08 and SC-10 with **example data baked into the preview only**, each under a "PREVIEW · example data" ribbon. It uses the same screen components as the real flow, driven by a preview-only state, so the layout, tabs, sheets, counts and states can be compared with the designs and tapped through. It is excluded from release builds (checked by a test that the production bundle has no reference to it). It is a design aid, **not** evidence that scanning works.

## 10. Test plan (what "tested, no crashes, no bugs" means here)

**Automated, every change**
| Layer | What is tested |
| --- | --- |
| Classification | Every branch of §9.2 incl. order of precedence, location tag, not-assigned, unknown, found, misplaced, found-from-lost, a replaced tag, a voided tag, lower- and mixed-case EPCs, EPCs with spaces, empty and absurdly long EPCs |
| Session engine (scripted feeds) | 1,000 and 20,000 expected assets; bursts of 400 tags per 100 ms with heavy duplication; the same tag across many batches (counted once, count and best RSSI updated); pause and resume (duration excludes pauses); idle auto-complete; finish turns all unseen into missing; counts always equal the sum of lists; % rounding; zero expected; everything found; nothing found |
| Persistence | Kill after any batch and resume: identical counts and lists; half-written batch is not applied; corrupt row is skipped with a note, never a crash; 20,000-read session saves in time |
| Decisions and report | Each §9.3 action sets the right result and `action_taken`, lowers `pending_action_count` exactly once, can be undone before submit; Confirm all; submit disabled while pending or untick; keep on hold; report numbers equal the engine |
| Outbox and upload | Order (header → reads → finish → resolve → confirm), backoff, partial failure resumes from the failed step, replay twice creates nothing twice, task rejected, 401 (wiped device), 429, timeout |
| **Local vs server** | Run a scripted session in the engine, upload it to the real test API, then compare counts of Found, Missing, Unknown, Misplaced, From lost and `found_pct` with what the server computed; the two must be equal, and the documented provisional cases (3.5) are checked separately |
| API | Every new route: tenant isolation, branch scope, permission, idempotency, limits, history events, error shapes |
| Reader layer (fake native module) | 100 ms batching, one batch event never per read, de-duplication, one sound per tag, minimum volume during audit, trigger table per screen, trigger off on locked screens, lifecycle calls on blur, background, lock, sign-out |
| Types | `tsc --noEmit` clean in `apps/mobile` and `apps/api` |

**In the simulator / preview (you tap, I compare):** SC-01 and SC-02 for real; every other screen and sheet in the preview, in each state: empty, scanning, complete, paused, many pending, nothing pending, offline, extra-large text, high contrast, long names.

**Performance (logged numbers):** classification of 400 tags per batch under 10 ms; saving a batch under 20 ms; a 20,000-row Found list scrolls without dropped frames; Finish on 20,000 expected under 1 s.

**On the C72 (marked "Built, not device-tested" until run):** trigger behaviour, continuous read of 300 tags with a smooth count, no duplicate beeps or freezes, sounds and vibration per §5.4, signal finder behaviour, kill and resume, flight-mode audit of about 1,000 assets with the web result matching exactly, tag assignment of 50 tags, replace tag, lock/background/sign-out freeing the reader, temperature and disconnect handling. These are §13 tests 2 to 6 and 12.

## 11. Known gaps and deviations to expect (declared now)
- **"Missing 2 audits"** in SC-08 and the like: shown as "Missing N days" (same decision as M4).
- **SC-09 Write tag** and any write/lock step: removed.
- **"Tag weak"** read quality: shown only if the reader reports it; the plan does not invent a threshold.
- **"Read in" a place that is not downloaded** (SC-05): the place name comes from the downloaded location list; for an unknown asset the screen says what is known.
- **Misplaced assets whose home is in a not-downloaded place** are provisional offline (3.5).
- **Camera for a photo in "report issue" from SC-05** works as in M4.
- **A-03 (mark found by barcode)** and the TA-* screens are M6; the engine pieces they need are built here and exposed.

## 12. Dependencies on other modules
M2 (scanner screens SD-02 to SD-05) will reuse the reader layer built here; until then reader power, session and read mode use the server's device profile values. M6 (tasks) will start sessions with a task pre-filled using the same engine. M9 (sync screens) will show the outbox rows this plan creates. M11 sign-out and switch-branch guards use the function built here.

## 13. Effort and order
Server and engine (steps 1 to 5): about 40% of the work and almost all of the risk, fully testable here. Reader layer and the Android build (step 6): about 15%, needs the device for the real check. Screens and sheets (steps 7 to 10): about 30%. Hardening, design comparison, documents (11 to 13): the rest. Each step is reported with test counts and screenshots before the next begins.

## 14. Questions for you
1. **The device.** Is the C72 (or C66) available on USB, and when? The Android build and the reader layer can be written first, but **nothing in M5 can be called Done without it**. (Recommended: start now; device day after step 10.)
2. **Developer preview** of the scan screens with example data, development builds only (section 9). OK? It breaks nothing in the "no fake data" rule because it is not in the real app. (Recommended: yes.)
3. **Upload shape.** Replay the existing idempotent routes in order (recommended, smaller) or build the single `POST /sync/batches` from the pack?
4. **Places not downloaded.** Block audits of a place that is not on the handheld and offer to download it (recommended), or allow it online-only?
5. **Provisional offline classification** (3.5): show a small "to be confirmed by the server" note on Unknown items whose asset could belong to a place that is not downloaded, and reconcile after upload (recommended), or hide the difference?
6. **Sounds.** OK to generate the six tones myself as WAV files at build time (recommended) or will you supply sound files?
7. **Scope check.** SC-04 (assign) is included here; TA-01 to TA-06 and A-03 stay in M6. OK?

My recommendation for all seven: as written. Say "go" and I start with step 1.

## 15. Build log and changes against this plan (2026-12-07)

**Done and tested**
- Server (`apps/api`): `POST /assets` (create from an unknown tag, binds the tag, safe to send twice via `assets.client_ref`, migration 0027), `POST /unknown-tags`, `GET /audit-sessions/:id/result` and `/results`, `startedAt` on start and `durationSeconds` on finish (an offline audit keeps its real times), `reads` made safe to send twice (read counts no longer add up on a repeat), `tags/bind` answers a repeat of the same bind with 200. 4 new API tests plus the local-vs-server test; the audits, tags, inventory and sync suites still pass.
- Phone: migration 3 (`scan_sessions`, `scan_expected`, `scan_reads`, `scan_decisions`), `src/scan/` (EPC cleaning, `AuditSession` engine, SQLite tag lookup, upload, submit, `ScanController`), `src/reader/` (extended contract, `ChainwayReader`, no-scanner driver), outbox kind `scan_session`.
- Tests: mobile 116 passing (engine 18, upload through the outbox 5, reader and controller 16); `tsc` clean in both apps. **The end-to-end test runs the phone's own engine against this database and the real routes, and the handheld's Found, Missing, Misplaced, Unknown, From-lost and percentage equal the server's**, including a connection drop half way, a repeat upload, a new asset created from an unknown tag, and the note and duration.

**Changed from the plan**
- `not_assigned` and the printed-tags stream are dropped: the server never produces that class, so the phone does not either. The engine has the five classes the server uses.
- The upload replays the existing idempotent routes in order (question 3, recommended option), with a saved position so it resumes where it stopped.
- The Chainway native module already exists in `~/RFIDSaaS/.../chainway-c72` with 100 ms batching and the events the driver uses; step 6's Android half will copy and adapt it rather than write a new one.

**Found while testing**
- A blank signal-strength text from the reader was read as 0 dBm (the strongest possible). Fixed and covered by a test.

**Next:** SC-01 and SC-02 (checkable on the simulator), then SC-03 with its sheets and SC-10, SC-04, SC-05 to SC-08, the developer preview, sounds, the Android module and build, hardening, design comparison.
