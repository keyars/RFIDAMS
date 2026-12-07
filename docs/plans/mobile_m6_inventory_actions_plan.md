# Mobile app: Inventory action placeholders, implementation plan

Status (2026-12-07): **built in code, tested with automated tests; not yet checked on the simulator** (it was on the PIN screen). Section 12 is the build log. All section 11 recommendations were adopted.
Source of truth: the designs `MV01-Move`, `CO01-CheckOut`, `CO02-CheckIn`, `TA06-ReplaceTag`, `SC08-Finder` (PNG and `.dc.html` in `docs/mobile/`), [MOBILE_APP.md](../MOBILE_APP.md), the existing server routes in `apps/api/src/routes/handheld-operations.ts`, `handheld-tags.ts`, `handheld-sightings.ts`, and the earlier plans (M4 section 10 declared these as placeholders).

## 0. What this plan covers

Five placeholder screens reached from Inventory (I-08 Asset and I-03 Location):

| Screen | Opened from | Server (already built) | Design |
| --- | --- | --- | --- |
| MV-01 Move location | I-08 "Move", Scan tab tools | `POST /handheld/moves` | MV01-Move |
| CO-01 Check out | I-08 "Check out" | `GET/POST /handheld/checkouts` | CO01-CheckOut |
| CO-02 Check in | I-08 "Check in" (asset already out) | `POST /handheld/checkins` | CO02-CheckIn |
| TA-06 Replace damaged tag | I-08 "Replace tag" | `POST /handheld/tags/replace` | TA06-ReplaceTag |
| SC-08 Signal finder | I-08 "Locate", I-03 "Find missing", D-04 | `POST /handheld/sightings`, `GET /handheld/watchlist` | SC08-Finder |

Already done and only needing a device: I-03 "Start audit here" and "Scan location tag" (SC-01/02/03 are built).

Out of scope: tag writing (removed by decision), TR transfers, TA-01 to TA-05 tagging jobs, SC-04 to SC-07. They have their own plans.

### The one hard fact that shapes the whole plan

This iPhone and simulator have **no RFID scanner**. The rule stays: anything that must read a tag shows the alert "No scanner integrated". So each screen is built so that **everything except the physical read works without a scanner**, and the read step has a second, equivalent route that is real, not a mock:

| Step in the design | With a scanner | Without a scanner (real, shipped) |
| --- | --- | --- |
| Move: "Scan location tag" | read the location tag | **Pick** (design already has this button): choose from the branch's locations |
| Move: "Scan assets" | read tags | asset arrives **pre-added** from I-08, or add by search (I-06 style picker) |
| Check out: "Scan badge" | read badge | **Pick a person** (design already has this button) |
| Check out: "Scan assets" | read tags | pre-added from I-08, or add by search |
| Check in: "Scan a returned asset" | read tag | tap a row in "Checked out to …" to mark it returned |
| Replace tag: scan asset | barcode or old tag | arrives pre-selected from I-08 |
| Replace tag: read the new tag | read the new EPC | **needs the scanner** (alert). Optional typed EPC, see question 2 |
| Finder: signal meter | live RSSI | **needs the scanner** (alert). The meter, list and Found / Not found buttons are fully built and testable with the design's "Preview closer / farther" buttons |

So on the simulator we can test 100% of Move, Check out and Check in end to end against the real server, and about 85% of Replace tag and the finder. The remaining part is "Built, not device-tested", declared as before.

## 1. Business rules (from the server, so the app must agree)

**Move** (`POST /handheld/moves`, permission `transfer.scan_handheld`)
- Destination must be an active location in **this handheld's branch**. Assets registered in another branch are refused (409, "use a transfer").
- Disposed assets are skipped. Assets locked by a pending transfer or disposal are refused. Locations under an audit freeze are refused.
- Optional reason from the `move_reason` lookup (design chips: Returning to home, Reorganised, New joiner, Repair done; the real list comes from the server's lookups, not hard-coded).
- The move also records a sighting at the new location (and recovers a missing asset). Result `{moved, unknown}`.
- Uploads carry the scan time (`scannedAt`, never in the future).

**Check out** (`POST /handheld/checkouts`, permission `checkout.manage`)
- Needs the person (badge or employee code), 1 to 100 tags, a **signature** (required), optional due date (default = company setting, never in the past), optional note, and a `clientRef` (safe to send twice).
- Refused: employee left or inactive; tags not in the register; assets not available (already out, locked, disposed, missing, not in this branch).
- `GET /handheld/checkouts?badge=` returns the person and what they already hold (the design's "1 item already out").

**Check in** (`POST /handheld/checkins`, permission `checkout.manage`)
- Tags of returned assets, optional damaged tags, optional location to put them in (same branch, not frozen).
- Damaged returns raise a notification to the Branch Manager (the design says "an issue was raised"). Assets that are missing are recovered by the sighting.

**Replace tag** (`POST /handheld/tags/replace`, permission `tag.bind_handheld`)
- Asset must have an active tag (else 409 "use bind"); the new EPC must differ and must not belong to another asset; the old EPC stays as an alias; reason text 2 to 200 characters (design chips: Damaged, Peeling, Can't be read, Missing).

**Finder**
- Watch list = missing assets of the branch (`GET /handheld/watchlist`). A read is reported with `POST /handheld/sightings` (recovers a missing asset when `recover` applies). "Not found here" only skips locally. "I found it" = a sighting plus a saved note.

## 2. Gaps found in the server (to fix first)

1. **Untagged assets cannot be moved or checked out from I-08.** Move and check-out take EPCs only. An asset with no tag (barcode only) has none. Fix: accept `assetIds` as well as `epcs` (same checks). Without this, "Move" on an untagged asset is impossible. Question 1.
2. **No offline-safe move or check-in id.** Move and check-in have no `clientRef`. A retry after a lost reply is harmless for moves (the second finds the asset already there) but a check-in retry is also harmless (no open checkout). Verified by test in step 1, no change expected; add `clientRef` only if a test shows a duplicate history row.
3. **Return-to-employee list.** The app already keeps `employees` and `checkouts` locally (sync). Confirm the checkout rows hold employee id, asset id, due date and out-since, and that the employee row has a job title. Missing columns are added to the sync (small, one migration on the phone only).
4. **Move reasons list.** Confirm `move_reason` lookups reach the phone with the sync settings; if not, add them (the chips must be dynamic).
5. **Photos or condition on check-in**: the design has Good / Fair / Damaged per returned asset. The server takes only "damaged" (a list). Good and Fair are both "not damaged". Fair is kept as a note on the check-in history line only if question 3 says so.

## 3. Shared building blocks (built once, used by all five)

- **ScannerStrip**: the dark "Connected · C72 · RFID mode · 76% · Scan" bar from the designs (one component, driven by the reader state; on iOS shows "No scanner" state instead of a fake "Connected").
- **StepCard** with the numbered marks (1, 2, 3 turning into green ticks when done), as drawn.
- **PersonPicker** (employees from the local database: search by name or code, shows "N items out") and **LocationPicker** (branch locations tree; reuse the one in `sheets.tsx`, moved to a shared file).
- **AssetAdder**: search by code, name, serial or EPC (reuses I-06's query) with the result added to a list; scanning adds the same way. Duplicate adds are ignored with a short note ("Already added").
- **SignaturePad**: finger drawing on a canvas (react-native-svg is already installed, so no native module), Clear, produces a PNG data string under the server's 2 MB limit. Needs a gesture handler (already present with React Navigation).
- **DoneCard**: the green finished state from the designs with the "Saved here; syncs at the next upload" line, and "Back to Tasks" (goes to D-01 or back to the asset when opened from I-08).
- **Outbox kinds**: `asset_move`, `checkout`, `checkin`, `tag_replace`, `sighting` (the outbox already supports ordered, retryable jobs; these are new `kind`s with their own uploader, 4xx = final with the server's message shown on the item and in the Waiting list).
- **Local effect straight away** (offline-first): after submit, the local `assets` row is updated at once (new location, custodian and status, new EPC) and `checkouts` gets a row, so I-08, lists and the dashboard show the change without waiting. When the server answer differs, the next sync overwrites the local value and a notice is shown (same pattern as audits).

## 4. Screen by screen

### 4.1 MV-01 Move location
- Header "Move location · Change where assets live". Strip. Step 1 Move to: "Scan location tag" (alert on iOS) or **Pick** (LocationPicker). Chosen place shows its full path and "location tag read" or "picked".
- Step 2 Assets to move: list of added assets "name · code" with "from {current place} → {destination}" and a badge (the reason colour as designed), each removable (✕); "Scan assets" / "Scan another asset (n)". When opened from I-08 the asset is already in the list and the destination is empty.
- Step 3 Reason: chips from the server lookups; preselect none and allow none (server reason is optional). A "Returning to home" chip appears only when the destination is the asset's home location (computed, not hard-coded).
- Bottom button "Move n assets to {place}" disabled until place and at least one asset. Tapping saves to the outbox, updates local assets, shows the DoneCard "n assets now belong to {place} ({reason}). Saved here; syncs at the next upload."
- Guards: destination equals current location (note "Already there", skipped, not counted); asset in another branch (blocked locally with the server's wording, from the local data); disposed assets (blocked); offline is fine.
- Permission missing: the screen never opens (the I-08 button already explains).
- Failure after upload: the Waiting list shows "Move of AST-000439 failed: {server message}" and the local change is rolled back at the next sync.

### 4.2 CO-01 Check out
- Step 1 Who: "Scan badge" (alert on iOS) or **Pick a person** (PersonPicker). Chosen person card with initials, "Name · EMP code", "department · badge read or picked · N items already out". Blocked inline with a red note when the person has left or is inactive.
- Step 2 What is going out: added assets (name, code, "place · condition") with ✕; from I-08 the asset is pre-added. Only available assets can be added: an asset already out, missing, disposed, locked or in another branch is refused at add time with the reason (from local data), not at upload.
- Step 3 Due back: chips Today, 3 days, 1 week, 1 month, No date. The default preselected chip is the company's default check-out days from settings (not fixed "1 week"). "No date" is allowed only if the server setting allows it, else hidden.
- Step 4 Signature: SignaturePad (dashed box, "{First name} signs here"), Clear. The button stays disabled until a signature exists.
- Button "Check out n assets" (amber, as designed). Saves to the outbox with `clientRef`, sets custodian and status "checked out" locally, DoneCard "n assets checked out to {name}, due back {in 1 week}. Saved here; syncs at the next upload."
- Large payload: the signature is stored as a file next to the outbox row, not inside the row.

### 4.3 CO-02 Check in
- Opens in two ways: from an asset (I-08 "Check in", the asset's holder is found from local `checkouts`) or from the Scan tool (scan any returned asset; its holder is found the same way). Header card: person, "n assets out · m due today" (counts from local data).
- "Scan a returned asset" (alert on iOS) or **tap a row** to mark returned. List "Checked out to {first name}": each row "name · code", "Out since {date} · due {date}", status "Still out" (amber) / "Overdue" (red, computed from the company time zone) / "Returned ✓" (green).
- A returned row shows condition chips Good / Fair / Damaged (Damaged red). Optional "Put back in {location}" picker defaulting to the asset's home location.
- Button "Check in n assets". DoneCard "n returned by {name} to {place}. {k} marked damaged, an issue was raised. {r} still out."
- A tag read for an asset that is not checked out: "This asset is not checked out" (no crash, nothing added).

### 4.4 TA-06 Replace damaged tag
- Three numbered steps as designed. Step 1 Find the asset: pre-selected when opened from I-08 (shows "name · code · current tag EPC …0412"); otherwise scan (alert on iOS) or search. Step 2 reason chips Damaged, Peeling, Can't be read, Missing (stored as the reason text the server keeps). Step 3 read the new tag: the reader's next read is the new EPC (alert on iOS).
- Checks before upload from local data: new EPC well-formed (`cleanEpc`), not equal to the current one, not already bound to another asset (local `asset_tags` / EPC lookup) with the other asset's name shown.
- Result card as designed: "Tag replaced. New tag EPC …04A2 is active. The old tag EPC …0412 is kept as an alias." (No "locked" wording: we do not write tags, so it says "bound".) Buttons: Open asset (back to I-08, refreshed) and Done.
- Offline: saved in the outbox, the local asset shows the new EPC at once, and finds by either EPC.

### 4.5 SC-08 Signal finder
- Two tabs: **One asset** and **List · n missing**. One asset: header card "code · missing N days" and name (when opened from I-08 Locate it is that asset; from I-03 "Find missing" the list tab opens).
- Meter: ring with percent and dBm, colour and word by strength (Very close ≥ 80 green, Getting closer ≥ 45 amber, Far > 0 red, No signal grey, exactly the design's thresholds), "Beeps get faster as you get closer · slow / medium / fast / sound off".
- Signal maths: RSSI to percent with a smoothing filter (to stop jitter), 3 reads per second at most drawn, "No signal" after 2 seconds with no read. The pure function is unit-tested.
- Buttons: Preview farther / closer (kept as a development aid, hidden in release), **Sound on/off**, **Not found here** (skip to the next missing asset), **I found it** (records a sighting at the current place, then "Found ✓ · saved for sync").
- List tab: the branch's missing assets sorted by signal, "Hunting n missing assets in {place}. Any one that answers moves to the top." with percent per row; tapping a row switches to One asset for it.
- Sound: the six tones are in the scan plan; the finder uses beep tones from the same sound module (build it once, here, with `expo-audio`; needs a device-less unit test of the interval function and a manual listen).
- On iOS (no scanner): the screen opens, shows "No scanner integrated" on Start and keeps the meter at "No signal". Everything else works.

## 5. Navigation and wiring

- Register `MV-01`, `CO-01`, `CO-02`, `TA-06`, `SC-08` in `RootNavigator` (replacing the placeholders) with the shared error boundary.
- I-08 buttons already pass `assetId`; add `from` so "Back" and "Open asset" return correctly.
- I-08 gets refreshed when returning (local reload) so the new place, custodian and status show at once.
- The Scan tab tools "Move", "Check out", "Check in" (SC-01) open the same screens without a pre-selected asset.
- Dashboard "Waiting" and the Waiting list show the new outbox kinds with plain wording.

## 6. Build order (each step reported with test counts before the next)

1. Server: `assetIds` support for moves and check-outs (question 1), tests; confirm items 2 to 5 of section 2, tests. API tests run one file at a time.
2. Data layer: outbox kinds and uploaders for move, check-out, check-in, tag replace, sighting; local effects; pure rule functions (`canMove`, `canCheckOut`, `dueChips`, `finderLevel`, `beepInterval`); unit tests.
3. Shared building blocks (section 3) with view-model tests.
4. MV-01, then CO-01 (with SignaturePad), CO-02, TA-06, SC-08, one at a time, each tested on the simulator against its PNG.
5. Sound module for the finder.
6. Hardening (section 8), design comparison with a written deviation list, docs (`HANDHELD-API.md`, this plan's build log).

## 7. Testing

**Automated, against the real API** (new files, run one at a time): move (happy path, other branch refused, locked, frozen, unknown tag, untagged by asset id), check out (happy, signature missing, person left, already out, wrong branch, repeated `clientRef` gives 200), check in (happy, damaged raises the notification, not checked out, with location), replace tag (happy, no active tag, same EPC, EPC of another asset), sighting recovers a missing asset. Each also checks `asset_history` and the activity log lines.
**Phone engine tests** (vitest): rules, due-date maths in the company time zone, outbox ordering and retry, local effects and their rollback after a server refusal, finder signal maths, EPC and duplicate handling.
**Simulator walk-through** (you tap, I read the screenshots): Move from I-08 with Pick; Check out with Pick a person and a signature; Check in by tapping a row; offline versions of all three (airplane mode, then back online and watch Waiting empty); Replace tag up to the scanner step; finder meter with the preview buttons.
**Number checks**: after each flow the asset's place, custodian, status and history on I-08 equal the server's (same technique as the audit end-to-end test).

## 8. Hardening checklist
Double-tap on the submit button sends once; leaving mid-way keeps nothing half-saved (draft kept only for Check out, with the signature, for 24 hours); very long names; extra-large text; high contrast; 100 assets in a Move (list stays smooth); signature on a small screen; rotate-safe; permission lost while the screen is open; session token expired during upload (re-sign-in then resume, as for audits); sound off by default if the phone is silent.

## 9. Known gaps declared now
- Tag reading steps (scan location tag, scan badge, scan assets, new tag, finder meter) are "Built, not device-tested" until the Android module and a C72 are available.
- Sound can be listened to only on a real phone; unit tests cover the timing only.
- Camera-based barcode or QR reading is not part of this plan (question 4).

## 10. Effort
Server 1/10, data layer and shared parts 3/10, five screens 4/10, hardening and comparison 2/10. Order of value: Move, Check out and Check in first (usable today on any phone), then Replace tag, then the finder.

## 11. Questions (my recommendation first)
1. **Untagged assets in Move and Check out.** Recommended: add `assetIds` to the two server routes so an asset with only a barcode can be moved or checked out from I-08. Alternative: block with "This asset has no tag" (simple, but Move and Check out then fail for every untagged asset).
2. **Replace tag without a scanner.** Recommended: no typed EPC (it invites wrong tags); step 3 needs the reader. Alternative: a typed-EPC box for development builds only.
3. **Fair condition on check-in.** Recommended: Good and Fair both mean "not damaged"; Fair is added to the history note. Alternative: drop the Fair chip.
4. **Phone camera barcode scan** to stand in for the scanner on iPhones (expo-camera is already used for photos). Recommended: not now; it breaks the "No scanner integrated" rule you set. Alternative: add as a development-only helper.
5. **Finder preview buttons.** Recommended: keep in development builds only, hidden in release.
6. **Check-out draft.** Recommended: keep an unsent Check out draft for 24 hours (signature included) if the person leaves the screen. Alternative: no draft.
7. **Order.** Recommended: Move, Check out, Check in, Replace tag, Finder.

## 12. Build log (2026-12-07)

Built:
- **Server:** `assetIds` accepted by `POST /handheld/moves`, `/checkouts`, `/checkins` (plus `damagedAssetIds`), through `resolveTargets` in `lib/transfers.ts`. `sync/settings` now carries `rules.defaultCheckoutDays`. New API test for an untagged asset (move, check out twice with one `clientRef`, check in as damaged); `checkouts`, `handheld-sync`, `operations-rules` suites pass one at a time.
- **Phone data layer** (`src/ops/`): `rules.ts` (move and check-out checks, due chips from the company default, overdue words, finder signal maths), `store.ts` (people, open check-outs, move reasons, asset search, local effects with a full undo snapshot), `submit.ts` (move, check-out, check-in, replace tag, sighting), `signature.ts` (finger drawing to a real PNG, no native module), `finder.ts` (missing list, signal board). Outbox kinds `asset_move`, `checkout`, `checkin`, `tag_replace`, `sighting`; on a final refusal the phone is put back from the snapshot.
- **Screens** (`src/screens/ops/`): MV-01, CO-01, CO-02, TA-06, SC-08, shared parts, `useTagReads`. Registered in navigation. I-08 reloads when it regains focus.
- **Tests:** mobile 163 passing (new: `ops.test.ts` 13, `signature.test.ts` 4, two outbox tests for send, refusal undo and offline keep).

Deviations from the design, declared:
- "No date" chip is replaced by "Usual · N days" (the server always applies the company default when no date is sent).
- "Returning to home" chip is not special-cased (the phone does not know an asset's home); the chips are the company's own move reasons.
- Check-out badge scan only reads on a real scanner and cannot map a badge to a person offline, so it asks to pick the person.
- The finder buzzes on Android in time with the signal; the beep tones are not added yet (they come with the scan sounds). iOS has no beeps yet.
- Check-out draft kept for 24 hours was not built.

Not verified: the five screens have not been opened on the simulator; nothing that reads a tag has run on a real scanner.
