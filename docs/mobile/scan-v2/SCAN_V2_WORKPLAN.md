# SCAN_V2_WORKPLAN.md — Mapping S1–S10 to the Existing Codebase

Branch: `feature/scan-v2` (branched from `operations-live` after committing the approved Scan v2 pack `40e50c6`).
Source of truth: [SCAN_V2_PROCESS.md](./SCAN_V2_PROCESS.md), [SCAN_V2_IMPLEMENTATION_PLAN.md](./SCAN_V2_IMPLEMENTATION_PLAN.md), [.agents/rules/42-scan-v2.md](../../../.agents/rules/42-scan-v2.md), and all 37 boards in `screenshots/`.

**Parallel-run safety:** All existing Scan screens (`SC-01`..`SC-10`, `TA-01`..`TA-06`, `A-01`..`A-07`) remain registered and untouched until **Step S9** flips the routes and removes the old files. New Scan v2 screens live under `apps/mobile/src/scan-v2/` and `apps/mobile/src/screens/scan-v2/` with route IDs `SV-01`..`SV-08`.

---

## Step S1 · Database (§3) & API / Sync (§4)

### PostgreSQL Migration (backwards-safe: add → backfill → switch → drop later)
- **New file:** `db/migrations/0060_scan_v2.sql`
  - **D1:** Backfill `app.scan_sessions.location_chosen_by` `'location_tag_scan'` → `'qr_scan'`; relax/update check constraint to allow `'list' | 'search' | 'qr_scan'` (keeping `'location_tag_scan'` readable until S9).
  - **D2–D3:** `ALTER TABLE app.scan_sessions ADD COLUMN IF NOT EXISTS not_tagged_count integer NOT NULL DEFAULT 0, ADD COLUMN IF NOT EXISTS tag_method app.tag_bind_method, ADD COLUMN IF NOT EXISTS print_batch_id uuid REFERENCES app.print_batches(id)`.
  - **D4–D6, D10–D11:** `ALTER TYPE ... ADD VALUE IF NOT EXISTS` for:
    - `app.audit_result`: `'not_tagged'`
    - `app.audit_action`: `'tag_assigned'`, `'tag_changed'`, `'seen_no_tag'`, `'not_here'`
    - `app.tag_bind_method`: `'code_then_tag'`, `'label_code_scan'`
    - `app.asset_event_type`: `'verified'`
    - `app.read_classification`: `'old_tag'`, `'weak'`
  - **D7–D8:** `ALTER TABLE app.asset_tags ADD COLUMN IF NOT EXISTS label_barcode text, ADD COLUMN IF NOT EXISTS label_qr text, ADD COLUMN IF NOT EXISTS replace_reason text CHECK (... IN ('damaged','lost','wrong_tag','other')), ADD COLUMN IF NOT EXISTS replace_note text`, plus partial unique indexes `(company_id, label_barcode)` and `(company_id, label_qr)` `WHERE ... IS NOT NULL`.
  - **D9:** `ALTER TABLE app.print_batch_items ADD COLUMN IF NOT EXISTS label_barcode text, ADD COLUMN IF NOT EXISTS label_qr text` (backfilled with `epc_planned` for existing printed rows).
  - **D12:** `ALTER TABLE app.device_profiles ADD COLUMN IF NOT EXISTS weak_read_dbm smallint NOT NULL DEFAULT -65`.
  - **D13:** `ALTER TABLE app.scan_reads ADD COLUMN IF NOT EXISTS source text NOT NULL DEFAULT 'rfid'`.
  - **D14:** Ensure `locations` summary query / materialized counts expose `expected` (tagged), `not_tagged`, `last_audit_found_pct`, `last_audit_at` rolled up over subtrees.

### API & Sync Changes (`apps/api/src/routes/`)
- **Edit:** `apps/api/src/routes/handheld-sync.ts`
  - Pull `locations`: include `path`, `parent_id`, `has_children`, `asset_count`, `tagged_count`, `not_tagged_count`, `last_audit_at`, `location_tag_qr`.
  - Pull `assets`: include `code_suffix` (last 6 digits), `barcode_value`, `qr_value`, `location_id`, `tag_state`.
  - Pull `asset_tags`: include `label_barcode`, `label_qr`, `state` (`active` / `replaced`), `replaced_by_tag_id` (keep replaced tags for `old_tag` detection).
  - Pull `settings`: include `weak_read_dbm` from `device_profiles` (default `-65`).
  - **New route:** `GET /api/handheld/sync/print-batches` (open batches + `print_batch_items` with `epc_planned`, `label_barcode`, `label_qr`, `asset_id`, `state`).
- **Edit:** `apps/api/src/routes/handheld-scan.ts`, `handheld-audits.ts`, `handheld-tagging.ts`, `handheld-sightings.ts`
  - **New route:** `GET /api/handheld/assets/lookup?code=` (matches `label_qr`, `label_barcode`, `epc`, `barcode_value`, `qr_value`, `asset_code`, `location_tag_qr`).
  - **New / extended push handlers:** `tag_link` (with conflict detection → `409`), `tag_replace` (with `replace_reason`, `replace_note`), `tag_link_undo` (same open session), `tag_move`, `labels_applied` (chunks up to 500 EPCs), `untagged_decision` (`seen_no_tag` / `not_here`), `asset_verified` (writes `asset_history` `verified`, updates `last_seen_*` only when `location_id` given).
- **New test:** `apps/api/tests/scan-v2-api.test.ts` covering migration safety, `sync/print-batches`, `assets/lookup`, and every new push/outbox kind + 409 conflict rules.

---

## Step S2 · Reader & Imager Extensions (§6)
- **Edit:** `apps/mobile/src/reader/types.ts`, `apps/mobile/src/reader/ChainwayReader.ts`, `apps/mobile/src/reader/NoScannerReader.ts`
  - Add `readNearest({ powerDbm?, windowMs?, marginDb? })` → `{ best?, candidates, clear }` (`clear = best.rssi - second.rssi >= marginDb`, default `6`).
  - Add `scanImager()` → `{ value, symbology }` wrapping C72 2D optical imager cleanly.
  - Add `setTriggerMode('rfid-continuous' | 'rfid-nearest' | 'imager' | 'off')`.
  - Add `locate(epc)` event stream (`{ rssi }`), reusing SC-08's engine.
  - Add `pauseForSheet()` / `resumeFromSheet()` saving/restoring continuous inventory & RF power.
  - Tag reads below `weak_read_dbm` carry `weak: true`.
- **New file:** `apps/mobile/src/scan-v2/imagerMatch.ts` — 5-step imager classifier (`asset_tags.label_*` → `print_batch_items.label_*` → EPC → `assets.barcode/qr` → `locations.location_tag_qr`).
- **New hidden dev screen:** `apps/mobile/src/screens/scan-v2/SVDevReader.tsx` (accessible from `DEV` index) to test all 4 reader modes on the C72.
- **New test:** `apps/mobile/tests/scan-v2-reader.test.ts`.

---

## Step S3 · Shared Scan v2 Components (§10 S3)
- **New directory:** `apps/mobile/src/screens/scan-v2/components/`
  - `ProgressStrip.tsx` (compact 96 px strip with 72 px interactive Start/Pause/Resume ring)
  - `TabGrid.tsx` (3 × 2 grid for SV-03 Audit and 2 × 2 grid for SV-04 Assign, with counts & red pending dots)
  - `ScanListRow.tsx` (all variants: normal, light-grey untagged, purple assigned-now, old-tag, signal bars, done tick)
  - `BulkBar.tsx` (per-tab bulk action bar)
  - `FoldRow.tsx` (collapsible "Far away" / "Maybe next door" weak-read fold rows)
  - `ActionSheet.tsx` (bottom sheet with pinned bottom action buttons)
  - `KeypadSheet.tsx` (numeric last-digits asset code keypad + local `code_suffix` search)
  - `NewReadsPill.tsx` (`"12 new · show"` floating pill so lists never jump while reading)
- **New dev showcase screen:** `apps/mobile/src/screens/scan-v2/SVDevComponents.tsx`.

---

## Step S4 · SV-01 Hub & SV-02 Choose Location (§7, §9)
- **Edit:** `apps/mobile/src/data/db/schema.ts` (SQLite migration 8):
  - Add columns (`code_suffix`, `qr_value`, `label_barcode`, `label_qr`, `replaced_by_tag_id`, `location_tag_qr`, `has_children`), `print_batches` + `print_batch_items` tables, `location_counts` rollup table, and all §7 indexes.
- **New files:**
  - `apps/mobile/src/scan-v2/locationCounts.ts` (maintains `location_counts` rolled up to parents; never counts at render time)
  - `apps/mobile/src/screens/scan-v2/SV01Hub.tsx` (3 cards: Audit green, Assign purple, Verify blue; Continue card; My tasks today; hardware trigger → `SV-05`)
  - `apps/mobile/src/screens/scan-v2/SV02Location.tsx` (all 8 states: Audit, Assign, Search, QR, QRError, Parent note, Download-before-start, offline disabled; sticky parent headers, fold arrows, My task locations + Recent on top)
- **New test:** `apps/mobile/tests/scan-v2-location.test.ts`.

---

## Step S5 · SV-03 Audit + Audit Logic v2 (§8) + SV-07 Report
- **New files:**
  - `apps/mobile/src/scan-v2/auditEngine.ts` (v2 classifier: tagged-only `expected_count`, `not_tagged_count`, `weak` folding, `old_tag` non-counting, live in-memory tab maps, 1s batched SQLite writes, pending formula, linking-during-audit updates)
  - `apps/mobile/src/screens/scan-v2/SV03Audit.tsx` (all 7 states: Ready, Scanning, Missing, NotTagged, Unknown, Misplaced, FromLost + row action sheets + bulk bars)
  - `apps/mobile/src/screens/scan-v2/SV07Report.tsx` (ToDecide & Ready states, all 7 report lines, reviewer note, confirm tick, Keep on hold / Confirm & submit / Delete unfinished)
- **New test:** `apps/mobile/tests/scan-v2-audit.test.ts`.

---

## Step S6 · SV-06 Link Tag Sheet (Four Modes)
- **New files:**
  - `apps/mobile/src/scan-v2/linkChecks.ts` (implements all 4 "Checks before any link" rules: already-on-other-asset → Blocked + second-confirm move, retired/lost → Blocked, disallowed tag type → Blocked, checked-out/maintenance/disposed warning/block)
  - `apps/mobile/src/screens/scan-v2/LinkTagSheet.tsx` (all 5 boards: AssetFirst-Read, AssetFirst, TagFirst, ChangeTag, Blocked — supports both 2D label QR/barcode exact match and RFID nearest read + Locate beep + pinned buttons + done state)
- **New test:** `apps/mobile/tests/scan-v2-link.test.ts`.

---

## Step S7 · SV-04 Assign Tags (4 Methods) & SV-08 Summary
- **New files:**
  - `apps/mobile/src/screens/scan-v2/SV04Method.tsx` (4 radio cards: Printed labels, Asset code then tag code, One at a time, Pick from list)
  - `apps/mobile/src/screens/scan-v2/SV04Assign.tsx` (2 × 2 tabs: Not tagged, New tags, Tagged, Assigned now + Undo + sub-location grouping over 200 rows)
  - `apps/mobile/src/screens/scan-v2/SV04Sweep.tsx` (Printed-label sweep: in-memory `Set`, 1s batched `labels_applied` up to 500 EPCs, Applied / Not read yet by rack / Wrong place / Unknown tabs)
  - `apps/mobile/src/screens/scan-v2/SV04CodeThenTag.tsx` (2-step imager flow + `KeypadSheet` + auto-link + Undo banner + Just linked list)
  - `apps/mobile/src/screens/scan-v2/SV04Queue.tsx` (One-at-a-time walk order aisle → rack → shelf, Skip to end, Not here, Up next)
  - `apps/mobile/src/screens/scan-v2/SV08Summary.tsx` (Ring, 4 tiles, grouped lists, Keep tagging / Done · save)
- **New test:** `apps/mobile/tests/scan-v2-assign.test.ts`.

---

## Step S8 · SV-05 Verify Asset
- **New files:**
  - `apps/mobile/src/screens/scan-v2/SV05Verify.tsx` (all 5 boards: Ready, Verified, Elsewhere, NotAssigned, Several; "Where you are" room QR bar; writes `asset_verified` to outbox; last 10 verified list)
- **New test:** `apps/mobile/tests/scan-v2-verify.test.ts`.

---

## Step S9 · Switch Over Routes, Remove Old Screens & Web Admin (§2, §5, §12)
- **Mobile route switch:**
  - Edit `apps/mobile/src/navigation/routes.ts` & `RootNavigator.tsx`: switch Scan tab, status bar **Scan**, hardware trigger, `T-02`, `A-07`, `I-08`, `D-01` to `SV-01`..`SV-08` (keeping `SC08Finder`).
  - Remove old screens per §12 (`SC01`–`SC07`, `SC10`, `TA01`–`TA06`, `A04Misplaced`) and update `docs/mobile/MOBILE_APP.md` with replacement notes (§1).
- **Web Admin (`apps/web/src/`):**
  - Tags & Printing: "Print labels for a location" (`sort_order = 'walk'`, QR + barcode of EPC) + Batch view applied/not-applied counts & export by rack.
  - Device profiles: "Weak read limit (dBm)" (`weak_read_dbm`) input.
  - Audit result view: Not tagged section, folded weak-read count, tags assigned/changed during audit.
  - Asset history view: `verified` events and tag change reasons.
  - Locations: print location QR label from `location_tag_qr`.

---

## Step S10 · Chainway C72 Device Acceptance Tests (§11)
- Build `arm64-v8a` Release APK on `feature/scan-v2`, install on the connected Chainway C72 (`192.168.1.85:36715`), run all 14 acceptance checks in §11, and report Pass/Fail with notes.
