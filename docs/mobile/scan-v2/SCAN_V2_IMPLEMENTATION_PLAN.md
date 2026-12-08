# SCAN_V2_IMPLEMENTATION_PLAN.md: Rebuilding the Scan module (Audit, Assign tags, Verify)

This plan is for Google Antigravity, to change the handheld app that is **already built and working**. It replaces the Scan module with the approved **Scan v2** design and makes the matching changes to the database, the API and the web admin. Everything outside the Scan module stays as it is.

Read it with:

| File | What it is |
| --- | --- |
| `docs/mobile/scan-v2/SCAN_V2_PROCESS.md` | The approved process: every step, rule and edge case. It is the source of truth for behaviour. |
| `docs/mobile/scan-v2/screenshots/*.png` | 37 approved screens, named after their design file. |
| `docs/mobile/scan-v2/source/*.dc.html` | The original design files. Use them for exact text, colours and sample data. Never import or ship them. |
| `docs/mobile/MOBILE_APP.md` | The original build pack. Sections replaced by this plan are listed in §1. |
| `docs/DATABASE.md` | The database. The changes in §3 are applied on top of it. |

---

## 0. Contents

1. Scope: what changes and what stays
2. Screen map: old screens → new screens
3. Database changes
4. API and sync changes
5. Web admin changes
6. Handheld: reader module changes
7. Handheld: local data and performance
8. Handheld: audit logic v2
9. Handheld: screen by screen
10. Build order with Antigravity prompts
11. Device acceptance tests
12. Removal checklist

---

## 1. Scope

**What changes:**
- The Scan hub, location choice, audit scan, audit report, all tag assigning, and the old Lookup screen.
- These are replaced by eight new pages, **SV-01 to SV-08** (37 boards).

**What stays:**
- The theme, the app shell, the status bar and the bottom navigation.
- Sign-in, Dashboard, Inventory, Tasks (other than the links into Scan), Calendar, Reports, Sync, Notifications and More.
- The Chainway reader module, extended as described in §6.
- The offline database and the outbox, extended as described in §7.
- The signal finder **SC-08**, which is kept unchanged.

**MOBILE_APP.md sections replaced by this plan:**
- §5.5: the M5 Scan row and the A-xx / TA-xx rows.
- §9: audit scan logic, replaced by §8 here.
- §10: the M5 rows and the TA-xx rows.
- §12: phase P5, replaced by §10 here.

Mark those sections in MOBILE_APP.md with a one-line note: "Replaced by docs/mobile/scan-v2/SCAN_V2_IMPLEMENTATION_PLAN.md".

---

## 2. Screen map

| Old screen(s) | New | Route name | Design files |
| --- | --- | --- | --- |
| SC-01 Scan hub | **SV-01** Scan hub | `SV01Hub` | `SV01-Hub` |
| SC-02 Location | **SV-02** Choose location | `SV02Location` (param `mode`: audit / assign) | `SV02-Location-Audit`, `-Assign`, `-Search`, `-QR`, `-QRError`, `-Parent`, `-Download` |
| SC-03, SC-03 Live, SC-03a–e, SC-07, A-02, A-04 | **SV-03** Audit scan | `SV03Audit` | `SV03-Audit-Ready`, `-Scanning`, `-Missing`, `-NotTagged`, `-Unknown`, `-Misplaced`, `-FromLost` |
| SC-04, SC-04 Live, TA-01, TA-02, TA-03 | **SV-04** Assign tags | `SV04Method`, `SV04Assign`, `SV04Sweep`, `SV04CodeThenTag`, `SV04Queue` | `SV04-Assign-Method`, `-NotTagged`, `-NewTags`, `-Tagged`, `-AssignedNow`, `-Sweep`, `-Barcode`, `-Barcode-Keypad`, `-Queue` |
| SC-05 Lookup, SC-06 Several tags | **SV-05** Verify asset | `SV05Verify` | `SV05-Verify-Ready`, `-Verified`, `-Elsewhere`, `-NotAssigned`, `-Several` |
| TA-04 Tag problem, TA-06 Replace tag | **SV-06** Link tag sheets | Bottom-sheet component `LinkTagSheet` (modes: asset, tag, change, blocked) | `SV06-Link-AssetFirst-Read`, `-AssetFirst`, `-TagFirst`, `-ChangeTag`, `-Blocked` |
| SC-10 Audit report, A-06 | **SV-07** Audit report | `SV07Report` | `SV07-Report-ToDecide`, `-Ready` |
| TA-05 Tagging summary | **SV-08** Assign summary | `SV08Summary` | `SV08-Summary` |
| SC-08 Signal finder | unchanged | `SC08Finder` | — |
| SC-09 Write tag | **removed** | — | — |

**Links to rewire elsewhere in the app:**
- Status bar **Scan** button, bottom navigation **Scan**, and the hardware trigger on Dashboard, Inventory and Tasks → `SV01Hub`. The trigger on the hub itself → `SV05Verify`.
- T-02 task detail → audit task: `SV03Audit` with the task's location (skips SV-02); tagging task: `SV04Method` with the task's location and category filter.
- A-07 "Re-audit" → `SV03Audit`, a new session for the same location.
- I-08 asset detail: "Locate" → `SC08Finder`; "Replace tag" → `LinkTagSheet` in change mode.
- D-01 "My audits" and "Continue" → the paused or on-hold session in `SV03Audit` or `SV04Assign`.
- F-01 / SC-08 stay as they are. "Find it" on the Missing tab opens `SC08Finder` for that asset.

---

## 3. Database changes

Antigravity writes the migrations. Make each change backwards-safe: add first, backfill, then switch the code, then drop.

| # | Table / enum | Change | Why |
| --- | --- | --- | --- |
| D1 | `scan_sessions.location_chosen_by` | Allowed values `list`, `search`, `qr_scan`. Backfill `location_tag_scan` → `qr_scan`. | Locations are chosen by QR only |
| D2 | `scan_sessions` | `expected_count` now counts **tagged** assets only. Add `not_tagged_count int not null default 0`. | Untagged assets can't be read (Rule: expected) |
| D3 | `scan_sessions` | Add `tag_method tag_bind_method null` (assign sessions) and `print_batch_id uuid null` FK `print_batches` (sweep sessions). | Assign session knows how tags were linked |
| D4 | `audit_result` enum | Add `not_tagged`. | Report lists untagged assets |
| D5 | `audit_action` enum | Add `tag_assigned`, `tag_changed`, `seen_no_tag`, `not_here`. | New decisions in SV-03 |
| D6 | `tag_bind_method` enum | Keep existing values. Use `batch_confirm` for the printed-label sweep, `guided_queue` for One at a time, `scan_to_bind` for RFID nearest-tag links. Add `code_then_tag` (asset code, then tag code) and `label_code_scan` (tag identified by the QR or barcode printed on it). | The four tagging methods |
| D7 | `asset_tags` | Add `label_barcode text null`, `label_qr text null` (the codes printed on the tag label; both may be present). Partial unique indexes `(company_id, label_barcode)` and `(company_id, label_qr)` where not null. | Exact tag lookup from its label |
| D8 | `asset_tags` | Add `replace_reason` enum (`damaged`, `lost`, `wrong_tag`, `other`) null, and `replace_note text null`. | Change tag needs a reason |
| D9 | `print_batch_items` | Add `label_barcode text null`, `label_qr text null`, filled at print time (default: the EPC in both). `state` moves `printed` → `applied` when the sweep reads it. | Printed-label sweep |
| D10 | `asset_event_type` enum | Add `verified`. A verify writes an `asset_history` row with `location_id`, `device_id`, `user_id`, `meta.source` (`rfid`, `label_code`, `asset_code`). No scan session is created. | Verify asset (SV-05) |
| D11 | `read_classification` enum | Add `old_tag` (a replaced tag still on an asset: shown, never counted) and `weak` (below the threshold: folded, no decision). `location_tag` is no longer produced. | Weak reads and old tags |
| D12 | `device_profiles` | Add `weak_read_dbm smallint not null default -65`: reads weaker than this are classed `weak` for Misplaced and Unknown. It can be set per branch profile in the web admin. | Reads through walls |
| D13 | `scan_reads` | Add `source text not null default 'rfid'` (`rfid`, `label_code`). | Trace how a tag was identified |
| D14 | `summary_location_counts` | Make sure it carries `expected` (tagged), `not_tagged`, `last_audit_found_pct` and `last_audit_at` per location, including sub-locations (rolled up). | SV-02 row counts |

The `-65` dBm default is a starting point. Tune it per site in the web admin after the first device tests.

---

## 4. API and sync changes

### 4.1 Pull streams

| Stream | Change |
| --- | --- |
| `locations` | Each row carries `path`, `parent_id`, `has_children`, `asset_count`, `tagged_count`, `not_tagged_count`, `last_audit_at`, `location_tag_qr`. |
| `assets` | Each row carries `code_suffix` (last 6 digits of `asset_code`) for keypad search, `barcode_value`, `qr_value`, `location_id`, `tag_state`. |
| `asset_tags` | Add `label_barcode`, `label_qr`, `state` (active / replaced), `replaced_by_tag_id`. Replaced tags are kept so they can be recognised as old tags. |
| `print_batches` (new) | Open batches for the user's branches, with items `{epc_planned, label_barcode, label_qr, asset_id, state}`. Used by the sweep. |
| `settings` | `weak_read_dbm` from the device profile. |

### 4.2 Push (outbox kinds)

| Kind | Payload | Server rules |
| --- | --- | --- |
| `scan_session` | As before, plus `not_tagged_count`, `tag_method`, `print_batch_id`; reads carry `classification`, `rssi_best`, `source` | `expected_count` = tagged only |
| `tag_link` | `{client_id, asset_id, epc, label_code?, method, source, session_id?}` | One active tag per asset, one asset per tag. If the tag is active on another asset and `move_from_asset_id` is not given → `conflict`. If the asset already has an active tag → replace only with `replace_reason`. |
| `tag_replace` | `{asset_id, old_tag_id, epc, label_code?, reason, note?}` | Old tag → `replaced`, `replaced_by_tag_id` set, `replace_reason` stored |
| `tag_link_undo` | `{tag_link_client_id}` | Allowed only for links from the same open session |
| `tag_move` | `{epc, from_asset_id, to_asset_id}` | From the Blocked sheet after a second confirm; the from-asset becomes `not_tagged` |
| `labels_applied` | `{print_batch_id, epcs: [...]}` in chunks of up to 500 | Items → `applied`; assets `printed` → `tagged`; tags active |
| `untagged_decision` | `{session_id, asset_id, action: seen_no_tag / not_here}` | Stored on `audit_results` |
| `asset_verified` | `{asset_id, location_id?, source, at}` | Writes `asset_history` (`verified`); updates `last_seen_at` / `last_seen_location_id` only when a location is given |

When two handhelds were offline, conflicting links go to `sync_conflicts`, and the handheld shows them in SY-03. On upload, the first link wins.

### 4.3 Endpoints

- `GET /sync/print_batches` (new stream, §4.1).
- `GET /assets/lookup?code=` for barcode, QR or EPC, online only. Offline, the handheld looks up locally.
- Everything else keeps travelling through `POST /sync/batches` (the single write path).

---

## 5. Web admin changes

| Area | Change |
| --- | --- |
| Tags & Printing | "Print labels for a location": choose a location, then print one label per untagged asset, sorted by aisle → rack → shelf (`print_batches.sort_order = 'walk'`). Each label shows the asset name and code, plus a barcode and a QR of the tag's EPC. EPCs come from `epc_sequences` and are linked at print time (`asset_tags` with state `printed` → asset `tag_state = printed`). |
| Batch view | Applied / not applied counts per batch, refreshed from sweep uploads; export of not-applied labels by rack. |
| Device profiles | A "Weak read limit (dBm)" field (`weak_read_dbm`), per branch profile. |
| Audit result page | Add the **Not tagged** section (seen with no tag / not here), the folded weak reads (count only), tags assigned and changed during the audit, and the new actions in D5. |
| Asset record | History shows `verified` events, and tag changes with their reason. |
| Locations | Make sure every location can print its QR label from `location_tag_qr`. |

---

## 6. Handheld: reader module changes

Extend the JS interface in MOBILE_APP.md §6.1. Keep the existing functions.

```ts
// short-range single read for linking and Verify
Reader.readNearest(opts?: { powerDbm?: number; windowMs?: number; marginDb?: number })
  : Promise<{ best?: TagRead; candidates: TagRead[]; clear: boolean }>
// clear = best is at least marginDb (default 6) stronger than the next candidate

// 2D imager (QR / barcode) on the same trigger
Imager.scan(): Promise<{ value: string; symbology: 'QR' | 'CODE128' | string }>

// which engine the trigger drives on the current screen
Trigger.setMode(mode: 'rfid-continuous' | 'rfid-nearest' | 'imager' | 'off')

// Locate (finder) for one EPC, reusing SC-08's engine
Reader.locate(epc: string): EventStream<{ rssi: number }>
```

Rules:
- **Mode per screen:**

  | Screen | Trigger mode |
  | --- | --- |
  | SV-02 | `imager` (location QR) |
  | SV-03 | `rfid-continuous` |
  | SV-04 sweep | `rfid-continuous` |
  | SV-04 code-then-tag | step 1 `imager` (asset code); step 2 `imager` (tag label), or `rfid-nearest` when the user picks RFID |
  | SV-04 queue | `rfid-nearest` |
  | SV-05 | `rfid-nearest`; the label button switches to `imager` |
  | Link sheet | `rfid-nearest`; "Scan the QR or barcode printed on the tag" switches to `imager` |

- Opening a link sheet during an audit **pauses** the continuous inventory, saves its power setting and switches to `rfid-nearest`. Closing the sheet restores the power and shows **Resume**.
- Reads below `weak_read_dbm` are delivered with `weak: true`. The JS side classifies them (§8).
- The imager result is matched in this order:
  1. `asset_tags.label_qr` / `label_barcode`
  2. `print_batch_items.label_*`
  3. the EPC itself
  4. `assets.barcode_value` / `qr_value`
  5. `locations.location_tag_qr`

  That way one scan tells a tag label, an asset label and a location QR apart, and each screen accepts only the kinds it expects. SV-02 shows "That's an asset label…" for the wrong kind.

---

## 7. Handheld: local data and performance

- **Local columns.** Add the columns from §3 and §4.1.
- **Local indexes:**
  - `assets(location_id)`, `assets(code_suffix)`, `assets(barcode_value)`, `assets(qr_value)`
  - `asset_tags(epc)`, `asset_tags(label_qr)`, `asset_tags(label_barcode)`
  - `print_batch_items(epc_planned)`
  - `locations(parent_id)`, `locations(location_tag_qr)`
- **Location counts.** Keep a local `location_counts` table (total, tagged, not tagged, rolled up to parents). Update it on every tag link, so SV-02 never counts rows at render time.
- **10,000-row rule.** No screen loads more than 500 rows at once.
  - Asset lists are grouped by sub-location with counts (`GROUP BY location_id`). A group's rows load in pages of 100 when it is opened.
  - Use FlashList with fixed row heights.
- **Search.** The keypad searches `code_suffix LIKE '4233%'` or ends-with on `asset_code`. Text search uses SQLite FTS5 on name, code and serial, limited to 50 results.
- **Sweep.** Keep applied EPCs in an in-memory `Set`, and write them to SQLite and the outbox in batches every second (up to 500 EPCs per `labels_applied` item). Never write per read.
- **Audit sessions.** Keep the live maps per tab in memory. Write `scan_reads` in batches every second, so restarting the app mid-scan loses at most one second of reads.

---

## 8. Handheld: audit logic v2 (replaces MOBILE_APP.md §9.2–9.4)

### 8.1 Start

- **Expected set** = assets whose home location is in the chosen subtree **and** whose tag is `active`.
- **Not tagged set** = the rest of the assets in the subtree.
- Snapshot both counts into `expected_count` and `not_tagged_count`.

### 8.2 Classify each new read (first sighting)

```
if read.source == 'rfid' and read.rssi < weak_read_dbm: weak = true
tag = asset_tags[epc]
if tag and tag.state == 'replaced'                      -> old_tag   (show "Old tag of <asset>", never count)
elif tag is null:
     -> unknown (weak ? folded under "Far away" : Unknown tags tab)
else asset = tag.asset
  if asset has open missing_case                         -> found_from_lost
  elif asset.home in chosen subtree                      -> found      (weak reads still count as found)
  else                                                   -> misplaced (weak ? folded under "Maybe next door" : Misplaced tab)
```

**Missing** = expected − found. It shows as "not seen yet" while scanning and becomes a decision once scanning stops.

### 8.3 Decisions and pending count

| Tab | Decisions (`audit_action`) | Bulk |
| --- | --- | --- |
| Missing | `confirmed_missing`; Find it → SC-08 | Confirm all |
| Not tagged | `tag_assigned` (link sheet) · `seen_no_tag` · `not_here` | Mark all not here |
| Unknown tags | `tag_assigned` via tag-first link · `ignored` | Ignore all |
| Misplaced | `department_changed` (move here) · `flagged_to_return` | Flag all to return |
| From lost | `marked_found` · `marked_misplaced` | Mark all found here |
| Found | Change tag → link sheet (`tag_changed`) | — |

- `pending = unconfirmed missing + undecided not tagged + undecided unknown (strong) + undecided misplaced (strong) + undecided from lost`.
- Weak and old-tag reads never add to pending.

### 8.4 Linking during an audit

- When a tag is linked to an untagged asset, the asset moves to **Found**, and `expected_count` and found both go up by one (950 of 980 → 951 of 981).
- The tag leaves **Unknown tags** if it was there.
- An outbox `tag_link` is written with `session_id`.

### 8.5 Finish and submit

As before (MOBILE_APP.md §9.4), with the report showing these lines:

| Line | Shows |
| --- | --- |
| Found | read count + number tagged during the audit |
| Missing | |
| Not tagged | seen / not here |
| Unknown | assigned / ignored, plus the far-away count |
| Misplaced | moved / flagged, plus the weak count |
| From lost | |
| Tags changed | |

**Confirm and submit** stays disabled until `pending = 0` and the confirmation is ticked.

---

## 9. Handheld: screen by screen

Build each screen to match its screenshot. Use the exact text from the design file and the shared components (§10, S3).

| Screen | Must do |
| --- | --- |
| **SV-01 Hub** | Three choice cards (Audit green, Assign purple, Verify blue). Continue card (last paused or on-hold session). My tasks today (audit and tagging tasks due today; tap → straight to SV-03 / SV-04 with the task's location). The trigger on this screen opens SV-05. |
| **SV-02 Choose location** | Search field + QR button (imager). Filter chips (All, My tasks, Not audited 30+ days or Has untagged assets). "My task locations" first. Then groups by parent path with sticky headers, fold arrows and "Choose all". Each row shows radio, name, code, a mode-specific sub-line (last audited, red when over 30 days, or "N not tagged of M"), a count, a task badge, a cloud icon when the location isn't on the handheld, and › for sub-locations. The bottom bar shows the choice, a note when a parent is chosen, and Start, which becomes Download · size → progress → Start for locations not on the handheld (disabled offline). QR results: chosen + green banner; other branch → error sheet; asset label / unreadable → message. |
| **SV-03 Audit** | Compact strip (72 px ring = Start / Pause / Resume button, "X of Y found", tags read, timer, status chip). Six tabs in a 3 × 2 grid with counts and red dots. Bulk bar per tab. Rows by type (see the screenshots). Fold rows for weak reads. Row sheets per §8.3. Footer: "N to decide" + Finish audit → SV-07. The "12 new · show" pill keeps the list still while reading. |
| **SV-04 Method** | Four radio cards: Printed labels (recommended, shows the open print batch), Asset code then tag code, One at a time, Pick from the list. Start goes to the matching screen. Hide "Printed labels" when no open batch covers the location. |
| **SV-04 Assign (list)** | Strip ("605 of 640 tagged"), 2 × 2 tabs (Not tagged grey, New tags, Tagged, Assigned now). Grey row → asset-first sheet; tag row → tag-first sheet; tagged row → change sheet; assigned row → Undo sheet. Lists grouped by sub-location when over 200 rows (§7). |
| **SV-04 Sweep** | Strip shows "applied of batch size". Tabs: Applied, Not read yet (grouped by rack, biggest gaps first, open a rack to see labels with Locate), Wrong place (label read here, asset in another location), Unknown tags (not from this batch). No per-asset taps. |
| **SV-04 Code then tag** | Step 1: imager reads the asset's barcode or QR → asset card. "No barcode? Type its number" opens the keypad sheet (last digits, results from local search). Step 2: imager reads the tag label's QR or barcode (chips: Tag's code / RFID nearest). Linked automatically → banner with Undo → ready for the next asset. A "Just linked" list. |
| **SV-04 Queue** | One asset card at a time in walk order (aisle → rack → shelf), with a "where" hint and "N left on this shelf". The trigger reads the nearest tag and links → the next card appears. Skip for now (to the end), Not here. "Up next" list. |
| **SV-05 Verify** | "Where you are" bar (Not set, or set by scanning a room QR; Clear). Ready state with illustration, "Read nearest tag", and "Scan QR or barcode label instead". Results per the process doc: Verified + "Is it in Room X?" Yes / No → location chips; Belongs elsewhere → Move here / Flag to return; Tag not assigned → Assign to an asset (tag-first sheet) / Ignore; Several tags → pick. "Verify next" and "Verified today". |
| **SV-06 Link tag sheet** | One bottom-sheet component with four modes. **Asset first:** read step (RFID nearest, or the tag's QR or barcode) → result card (last 6 characters large, full code, "Exact match from the label's own code" or "Much stronger than any other tag", Locate) + tags already read → Assign. **Tag first:** tag card + Locate + label hint → choose asset (grey untagged first, then tagged marked "Will be replaced") → Assign, or Replace with a confirm. **Change:** reason chips, new tag card, amber warning to peel the old label off → Replace tag. **Blocked:** the tag is on another asset → Use another tag (primary) / Move tag here → second confirm. Every success → done state → Next untagged asset / Close. Buttons stay pinned at the bottom of the sheet. |
| **SV-07 Report** | On-hold banner; summary ring; "What was decided" rows with ✓ or "N to decide ›" linking back to the tab; reviewer note; confirm tick; Keep on hold / Confirm and submit; done state. |
| **SV-08 Summary** | Ring "637 of 640 tagged", four tiles (Assigned, Tags changed, Still not tagged, Blocked), grouped lists, Keep tagging / Done · save. |

---

## 10. Build order and Antigravity prompts

Work on a branch `feature/scan-v2`. Keep the old Scan screens running until step S9 switches the routes over.

| Step | Builds | Done when |
| --- | --- | --- |
| S1 | Database (§3) and API / sync (§4) | Migrations run on a copy of production data; the new streams and outbox kinds pass API tests |
| S2 | Reader and imager extensions (§6) | On the C72: nearest read with margin, imager on the trigger, locate, pause/resume of an inventory |
| S3 | Shared components: progress strip, tab grid, list row (all variants), bulk bar, fold row, action sheet, link sheet shell, keypad sheet | A dev screen shows every component state from the screenshots |
| S4 | SV-01, SV-02 | All 8 SV-02 states behave as in the screenshots, with 10,000 locations and assets |
| S5 | SV-03 + audit logic v2 (§8) + SV-07 | A real room audit matches the web audit result, including weak and old-tag reads |
| S6 | SV-06 link sheet (four modes) | Every check in the process doc's "Checks before any link" table works |
| S7 | SV-04: method, list, sweep, code then tag, queue + SV-08 | 10,000 printed labels confirmed by sweep; 200 assets linked by code-then-tag without searching |
| S8 | SV-05 Verify | All five result states, with and without a room QR set |
| S9 | Switch routes (§2), remove old screens (§12), web admin (§5) | No link in the app opens an old Scan screen |
| S10 | Device tests (§11) | All pass on a C72 (and a C66 if available) |

### Prompts (paste one at a time)

**Start**
> Read docs/mobile/scan-v2/SCAN_V2_PROCESS.md and docs/mobile/scan-v2/SCAN_V2_IMPLEMENTATION_PLAN.md in full, and look at every screenshot in docs/mobile/scan-v2/screenshots. Follow .agents/rules/42-scan-v2.md. Commit the pack as is: "docs(scan-v2): add approved Scan v2 design and plan". Then write docs/mobile/scan-v2/SCAN_V2_WORKPLAN.md, mapping each step S1–S10 to the files you will change in the existing app, the migrations, and the tests. Show me the work plan and wait for my OK.

**S1 · Data and API**
> Implement §3 and §4 of SCAN_V2_IMPLEMENTATION_PLAN.md. Write the migrations so they are safe on existing data (add, backfill, switch, then drop). Add API tests for every new outbox kind and its conflict rules. Don't change any handheld screen yet.

**S2 · Reader**
> Implement §6: readNearest with a margin, Imager.scan, Trigger.setMode, locate for one EPC, and pausing and resuming an inventory with its power restored. Add a hidden dev screen to try each one on the C72.

**S3 · Components**
> Build the shared components listed for S3 in §10, matching the SV screenshots exactly (sizes, colours, the 3 × 2 and 2 × 2 tab grids, grey not-tagged rows, fold rows, sheets with pinned buttons). Add them to the dev components screen.

**S4 · Hub and location**
> Build SV-01 and SV-02 from §9 and the screenshots, with the local counts table and the 10,000-row rules in §7. Include the QR results, the parent choice note and the download-before-start state.

**S5 · Audit**
> Build SV-03 and SV-07 with the audit logic in §8, replacing MOBILE_APP.md §9. Include weak-read folding, old-tag rows, all bulk actions, and the pending count.

**S6 · Link tag**
> Build the LinkTagSheet with its four modes from §9 and the process doc's "Checks before any link". The tag's own QR or barcode must give an exact match; the RFID nearest read must respect the margin.

**S7 · Assign**
> Build SV-04 (method, list, sweep, code then tag, queue) and SV-08 from §9, using the sweep and search rules in §7.

**S8 · Verify**
> Build SV-05 from §9, writing asset_verified to the outbox.

**S9 · Switch over**
> Rewire every link listed in §2, delete the old screens in §12, and make the web admin changes in §5. Search the code for every old route name and remove it.

**S10 · Test**
> Run the device tests in §11 and report each one as passed or failed, with notes.

---

## 11. Device acceptance tests

1. Choose a location from the list, by search, and by its QR. Check that a QR from another branch is refused and that an asset label is rejected on SV-02.
2. Choose a parent location. Check the note shows and that all its rooms are counted.
3. Choose a location that isn't on the handheld: it downloads first. Offline, Start stays disabled.
4. Audit a room of about 1,000 assets with a neighbouring room full of tags. Weak reads from next door fold and add nothing to pending. The counts match the web audit result after upload.
5. During that audit, tag 10 untagged assets from Not tagged. Each moves to Found and both counts go up by one each time.
6. Link a tag from Unknown tags by scanning its printed QR. Then try a tag that's already on another asset: it's blocked; Move tag here needs a second confirm.
7. Change a tag with reason "Damaged". Read the old label again: it shows as "Old tag of…" and isn't counted.
8. Submit is impossible with anything pending. The bulk actions clear their tabs.
9. Print 10,000 labels for a location in the web admin, stick them on, and sweep. Not-applied labels are grouped by rack; the web batch view matches.
10. Link 200 assets with Asset code, then tag code. Check there are no searches and no wrong links. Use the keypad search for 5 assets without a barcode.
11. Link 100 assets One at a time in walk order. Skip 3 and check they come back at the end.
12. Verify: once with no room set (answer the question), once with a room QR set (no question), and once each for a tag with no asset and for several tags close together.
13. Link the same tag on two handhelds while offline, then sync both. The second shows in Sync conflicts.
14. Kill the app during an audit, a sweep and a queue. Each reopens where it was.

---

## 12. Removal checklist (after S9)

- Screens: SC01Scan, SC02Location, SC03AuditScan (+Live, a–e), SC04AssignScan (+Live), SC05Lookup, SC06Several, SC07Unknown, SC09WriteTag, SC10AuditReport, TA01–TA06.
- Routes and deep links to them, and their unit tests.
- The `write_tag` and `lookup` entries on the Scan hub.
- Choosing a location by its RFID location tag.
- Keep SC08Finder and the reader write/lock functions: they are still used by the finder and may be needed later.
