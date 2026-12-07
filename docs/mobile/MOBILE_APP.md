# MOBILE_APP.md: RFID Asset Management Handheld App (Build Pack)

The build guide for the Android handheld app on the Chainway C72 / C66. Read it with:

- **`DATABASE.md`**: every table, column and enum named here comes from that file.
- **`docs/mobile/screenshots/`**: a picture of every approved screen, named after its design file (e.g. `SC03-AuditScan-Live.png`).
- **`docs/mobile/source/`**: the original design files (`.dc.html`), for reference only. They hold the exact text, colours and sample data, and the parts of long screens that are below the fold in the screenshot.

Status: all 12 modules (89 pages) are **Design approved**. This file starts the **Building (Antigravity)** stage. A page is **Done** only after it has been tested on a real Chainway handheld.

---

## 0. Contents

1. How to use this pack with Antigravity
2. Fixed rules and decisions
3. Stack and project layout
4. Design system (Cobalt Signal, handheld)
5. App shell, navigation and the trigger
6. Chainway reader module (native bridge)
7. Local database, offline data and sync
8. Security
9. Audit scan logic (the heart of the app)
10. Screens by module: what each one reads, writes and does
11. API the app calls (summary)
12. Build order and Antigravity prompts
13. Device acceptance tests (the Done stage)
14. Open items

---

## 1. How to use this pack with Antigravity

1. Unzip the pack into the root of the mobile repo. It adds `docs/mobile/` and `.agents/rules/40-handheld-ui-design.md`. Keep `DATABASE.md` at `docs/DATABASE.md`.
2. Build one phase at a time, in the order in §12. Paste that phase's prompt into Antigravity. Each prompt names the screens, the design files and the acceptance checks.
3. Every screen ID (S-04, SC-03, MO-06…) is used in four places: the design file name, the route name, the file name of the screen component, and the commit message, e.g. `SC-03 audit scan: status tabs and counts`.
4. Don't start a phase until the previous one passes its checks on the handheld.
5. The screenshots and design files are the reference for layout, wording, colours and states. Their numbers are **sample data**: the real app shows live data from the local database.

---

## 2. Fixed rules and decisions

| # | Rule |
| --- | --- |
| R1 | All scanning, tag assigning and audits happen **only** in this app, with the built-in Chainway reader. The web admin only manages data. |
| R2 | Every page works offline. Work is saved on the handheld first and uploaded later. |
| R3 | The auditor sees only the branches they are allowed: `user_scopes`, plus `device_profiles.allowed_branch_ids`. |
| R4 | Every scan starts with a **purpose** (Audit or Assign tags) and a **location**. Progress stays on the same screen: a ring around the Start button showing "X of Y found". The lists open from the status tabs below it. |
| R5 | An audit stays **On hold** until its final report is confirmed. It can be submitted only when nothing is pending (`scan_sessions.pending_action_count = 0`). |
| R6 | Sign-out and branch switching need waiting items to upload first (MO-02, MO-06). |

| Decision | Answer (3 Dec) |
| --- | --- |
| D1 Bottom navigation | Dashboard · Inventory · Scan (raised, centre) · Tasks · More. Calendar is inside Tasks and More. Reports is in More. |
| D2 Scanner hardware | Built-in Chainway reader only. No Bluetooth sled for now. |
| D3 Sign-in | 6-digit PIN on an approved handheld, or scan the employee badge to pick the user, then enter the PIN. Works offline. |
| D4 Reports | View only. No export or share on the handheld. |
| D5 Offline data | Locations of assigned tasks download automatically, plus any location added with "Download this location". |
| D6 Language | English only. |
| D7 Display | Light theme plus high-contrast mode. No dark theme. |
| D8 Blind audits | Not required. Counters always see the expected list. |

---

## 3. Stack and project layout

**Decided:**
- React Native, Android only.
- The built-in Chainway UHF reader, reached through a native Android module (§6).
- The backend API is the only way in and out. The app never connects to the database directly.
- Built in Google Antigravity, committing to GitHub.

**Suggested libraries.** Change any of these if you or Antigravity prefer something else. Nothing else in this pack depends on them.

| Need | Suggestion | Why |
| --- | --- | --- |
| Language | TypeScript (strict) | Shared types with the API |
| Navigation | React Navigation (native stack + bottom tabs) | Matches the shell in G-01 |
| Local database | SQLite with SQLCipher encryption (e.g. `op-sqlite`) | Fast for 100k+ assets offline; encrypted at rest |
| Lists | `@shopify/flash-list` | Smooth scrolling for 1,000+ assets (I-05, SC-03) |
| Server data and cache | TanStack Query on top of the local database | Online refresh without double logic |
| Small UI state | Zustand | Scan session state, banners |
| Secure storage | Android Keystore through a small native module | Device key, database key, tokens |
| Charts | `react-native-svg` with hand-drawn charts | The dashboard and report charts are simple bars, donuts and lines |
| Sounds | Short bundled WAV files played natively | Beeps must be instant (G-04) |

**Folder layout (suggested):**

```
app/
  native/            Android module: ChainwayReader, Barcode, Keystore, Integrity
  src/
    theme/           tokens.ts (section 4), type scale, components
    shell/           header, scanner status bar, bottom nav, banners (G-01..G-04, SD-01)
    reader/          JS side of the reader: useReader(), dedupe, sounds (section 6)
    db/              schema.ts, migrations, repositories (section 7)
    sync/            pull streams, outbox, upload, conflicts (section 7)
    auth/            enrol, sign-in, PIN, lock (section 8)
    scan/            audit and assign engines (section 9)
    screens/<module>/<ID>-<Name>.tsx   e.g. screens/scan/SC03-AuditScan.tsx
docs/  DATABASE.md  mobile/ (MOBILE_APP.md, screenshots/, source/, tokens/)
```

---

## 4. Design system (Cobalt Signal, handheld)

Same theme as the web admin, tuned for the handheld:
- Touch targets are at least 48 px. The primary actions are 52–56 px.
- Body text is 14–15 px in the designs. The App settings text size (MO-03) scales it to Small 14 · Standard 16 · Large 19 · Extra large 22.
- Headings use **Plus Jakarta Sans**. Body text uses **Inter**.

**Base colours:**

| Token | Hex | Used for |
| --- | --- | --- |
| `ink` | `#0B1B3F` | Text, scanner status bar background, phone frames |
| `ink2` | `#33415C` | Secondary text |
| `muted` | `#4A5A78` | Labels, sub-lines |
| `faint` | `#8E9BB8` / `#A9B6CC` | Hints, chevrons, disabled |
| `bg` | `#F5F7FB` | Page background |
| `card` | `#FFFFFF` with border `#E3E8F0`, radius 14 | Cards |
| `line` | `#EEF1F6` | Row dividers |
| `primary` | `#1F5EFF` (tint `#EEF3FF`, dark `#1F4FD6`) | Primary buttons, links, unread dot |
| `scan` | `#FACC15` | The yellow Scan / Start button, matching the hardware trigger |
| `success` | `#16A34A` (tint `#E7F6EC`, text `#126B34`) | Found, approved, done |
| `warning` | `#CA8A04` (tint `#FFF6E5`, text `#8A4B00`) | Misplaced, low battery, on hold |
| `danger` | `#DC2626` (tint `#FDEEEE`, text `#A61B1B`) | Missing, errors, disconnected |

**Module and task colours.** Each module or task type has one colour, used consistently on chips, icons, calendar dots and help topics.

| Type | Colour | Tint | Text |
| --- | --- | --- | --- |
| Audit | `#16A34A` | `#E7F6EC` | `#126B34` |
| Tagging | `#7C3AED` | `#F3EEFE` | `#6D28D9` |
| Find | `#DC2626` | `#FDEEEE` | `#A61B1B` |
| Transfer | `#EA580C` | `#FEF1E9` | `#B4440A` |
| Check-out | `#CA8A04` | `#FCF6E6` | `#8A6303` |
| Move | `#0D9488` | `#E8F6F4` | `#0B6E66` |
| Maintenance | `#475569` | `#EFF2F6` | `#33415C` |
| Sync | `#4338CA` | `#EEEDFB` | `#3730A3` |
| Profile | `#0284C7` | `#F0F8FD` | `#0369A1` |

**High-contrast mode (D7, MO-03):** black background, white text, a white 2 px border on cards, and yellow `#FFE500` chips with black text. It is stored in `device_profiles.high_contrast` as the default, and the user can override it on the handheld.

**Shared components:**
- App header, scanner status bar, bottom navigation, back header, card.
- Section label (11 px, bold, upper case).
- Chips, radio options, switch.
- Progress ring (176 px, with a separate yellow button inside).
- Status tabs with count badges.
- Bottom sheet, pinned footer, empty state, banner.

---

## 5. App shell, navigation and the trigger

### 5.1 Layers on every signed-in screen (G-01, G-02, SD-01)

1. **App header**:
   - Title and branch (with a branch chooser on the main tabs).
   - Sync icon, which opens SY-01.
   - Bell with an unread count, which opens N-01.
   - Avatar, which opens MO-02.
   - Inner pages use the back header instead: back arrow, title, sub-line.
2. **Scanner status bar** (dark):
   - Shows reader name and model, Connected / Not connected, RFID ready, and battery % with a bar (amber under 30%, red under 15%).
   - The yellow **Scan** button on the right opens SC-01.
   - Tapping anywhere else on the bar opens the SD-02 panel.
   - The bar turns red when the reader is not connected. Scan-only actions are then disabled, with the hint "Connect the scanner to continue".
3. **Page content.**
4. **Bottom navigation** on the five main tabs only: Dashboard D-01 · Inventory I-01 · Scan SC-01 (raised) · Tasks T-01 · More MO-01.

The status bar is hidden on the Start screens (S-01 to S-08).

### 5.2 System banners (G-03, `G-States.dc.html`)

Banners sit under the status bar. Each has one action:

| Banner | Action |
| --- | --- |
| Offline | (information only) |
| Sync failed | Retry |
| Low battery | (information only) |
| Update required | Install |
| Scanner disconnected | Reconnect |

When more than one applies, show only the most important. The order is: update required › scanner disconnected › sync failed › offline › low battery.

### 5.3 Hardware trigger (G-04)

One rule everywhere: the yellow trigger does the main scan action of the current screen.

| Where | Trigger does |
| --- | --- |
| Dashboard, Inventory, Tasks | Opens the Scan hub (SC-01) and starts reading |
| Scan hub | Reads in the chosen mode (single or continuous) |
| Live audit (SC-03) | Starts or pauses reading; counts update live |
| Tag assign (SC-04, TA-*) | Reads or writes the next tag in the list |
| Signal finder (SC-08) | Tracks the selected asset |
| Transfers, check-out, move | Adds scanned assets to the list |
| Sign-in, lock, blocked screens | Off. A badge scan works on Sign in only. |

Hold or toggle mode comes from Scanner settings (SD-04).

### 5.4 Sounds and vibration (G-04)

| Result | Sound | Buzz |
| --- | --- | --- |
| Found (expected asset) | Short high beep | 1 short |
| Misplaced | High–low double beep | 2 short |
| Unknown tag | Two low beeps | 1 long |
| Tag written / bound | Rising two tones | 1 short |
| Error (write failed, wrong tag) | Long low tone | 3 short |
| Task finished | Three rising tones | 1 long |
| Signal finder | Beeps faster as the signal gets stronger | Buzz at the strongest point |

Rules:
- The same tag never beeps twice in one session.
- Sounds can't be fully muted while an audit is running.
- Volume and vibration come from MO-03 and SD-04.

### 5.5 Route map (screen → design file)

Routes use the screen ID. Where one approved design covers several frozen pages, the design file is shared.

| Module | ID → design file (same name for the screenshot and the source file) |
| --- | --- |
| M0 Start and security | S-01 `S01-Splash` · S-02 `S02-Enrol` · S-03 `S03-Approval` · S-04 `S04-SignIn` · S-05 `S05-SetPin` · S-06 `S06-Branch` · S-07 `S07-Blocked` (states A–E) · S-08 `S08-AutoLock` |
| M1 Global | G-01 / G-02 / SD-01 `G01-Shell` · G-03 `G-States` · G-04 `G04-Trigger` |
| M2 Scanner | SD-02 `SD02-Panel` · SD-03 `SD03-ReaderCheck` · SD-04 `SD04-Settings` · SD-05 `SD05-Troubleshoot` |
| M3 Dashboard | D-01 `D01-Dashboard` · D-02 `D02-CardDetail` · D-03 `D03-Coverage` · D-04 `D04-Missing` · D-05 `D05-Performance` · D-06 `D06-Customize` |
| M4 Inventory | I-01 `I01-Inventory` · I-02 `I02-Locations` · I-03 `I03-Location` · I-04 `I04-Categories` · I-05 `I05-AssetList` · I-06 `I06-Search` · I-07 `I07-Filter` · I-08 `I08-Asset` · I-09 `I09-ReportIssue` |
| M5 Scan | SC-01 `SC01-Scan` · SC-02 `SC02-Location` · SC-03 `SC03-AuditScan` + `SC03-AuditScan-Live` + decision sheets `SC03a-Missing`, `SC03b-Unknown-Existing`, `SC03c-Unknown-New`, `SC03d-FromLost`, `SC03e-Misplaced` · SC-04 `SC04-AssignScan` + `SC04-AssignScan-Live` · SC-05 `SC05-Lookup` · SC-06 `SC06-Several` · SC-07 `SC07-Unknown` · SC-08 `SC08-Finder` · SC-09 `SC09-WriteTag` · SC-10 `SC10-AuditReport` |
| M6 Tasks | T-01 `T01-Tasks` + `T01-Tasks-Calendar` · T-02 `T02-TaskDetail` |
| M6 Audit | A-01 → SC-01/SC-02, location pre-filled from the task · A-02 → SC-03 Live · A-03 `A03-AuditItem` · A-04 → `SC03e-Misplaced` · A-05 → SC-08 in missing-list mode · A-06 → SC-10 · A-07 `A07-AuditStatus` |
| M6 Tag assign | TA-01 `TA01-TagScope` · TA-02 `TA02-TagMethod` · TA-03 → SC-04 Live · TA-04 `TA04-TagProblem` · TA-05 `TA05-TagSummary` · TA-06 `TA06-ReplaceTag` |
| M6 Find | F-01 `F01-MissingNearMe` · F-02 → SC-08 · F-03 `F03-FoundResult` |
| M6 Transfers | TR-01 `TR01-Transfers` · TR-02 `TR02-ScanOut` · TR-03 `TR03-ScanIn` |
| M6 Other | CO-01 `CO01-CheckOut` · CO-02 `CO02-CheckIn` · MV-01 `MV01-Move` · MT-01 `MT01-Maintenance` |
| M7 Calendar | CA-01 `CA01-Month` · CA-02 `CA02-Week` · CA-03 `CA03-Day` · CA-04 `CA04-Filters` |
| M8 Reports | R-01 `R01-Reports` · R-02 `R02-AuditHistory` · R-03 `R03-SessionResult` · R-04 `R04-Coverage` · R-05 `R05-MissingAge` · R-06 `R06-Tagging` · R-07 `R07-Productivity` |
| M9 Sync | SY-01 `SY01-SyncCenter` · SY-02 `SY02-UploadQueue` · SY-03 `SY03-Conflicts` · SY-04 `SY04-OfflineData` |
| M10 Notifications | N-01 `N01-Notifications` |
| M11 More | MO-01 `MO01-More` · MO-02 `MO02-Profile` · MO-03 `MO03-Settings` · MO-04 `MO04-About` · MO-05 `MO05-Help` · MO-06 `MO06-SignOut` |

The theme sheet and the two early Home options are not in this pack. Home Option B was chosen and became D-01.

---

## 6. Chainway reader module (native bridge)

The C72 / C66 have a built-in UHF reader and a 2D barcode engine. Both are driven through Chainway's Android SDK (the DeviceAPI library supplied with the handheld).

Use the UHF class for the built-in serial reader: `RFIDWithUHFUART` in current SDKs. Check the class and method names against the SDK version that matches the handheld's firmware before writing the bridge.

### 6.1 JS interface (the contract the screens use)

```ts
type ReaderInfo   = { model: 'C72' | 'C66' | string; serial: string; firmware: string };
type ReaderStatus = { connected: boolean; rfidReady: boolean; batteryPct: number; charging: boolean; tempC?: number };
type TagRead      = { epc: string; tid?: string; rssi: number; antenna?: number; count: number };

Reader.init(): Promise<ReaderInfo>            // power on + self-test (SD-03)
Reader.free(): Promise<void>                  // release on sign-out, lock and app background
Reader.status(): Promise<ReaderStatus>
Reader.setPower(dbm: number)                  // 5–30, default from device_profiles.rfid_power_dbm (20)
Reader.setSession(s: 'S0'|'S1'|'S2'|'S3')     // default device_profiles.gen2_session (S1)
Reader.setTarget(t: 'A'|'B'|'AB')
Reader.startInventory(mode: 'continuous'|'single')
Reader.stopInventory()
Reader.readTid(epc: string): Promise<string>
Reader.writeEpc(o: { targetEpc?: string; newEpc: string; accessPwd?: string }): Promise<void>
Reader.lock(o: { epc: string; accessPwd: string }): Promise<void>
Reader.verify(epc: string): Promise<boolean>  // read back after write
Barcode.scan(): Promise<{ value: string; symbology: string }>

// events (DeviceEventEmitter)
'reader.tags'     -> TagRead[]       // batched every 100 ms, never one event per read
'reader.trigger'  -> { down: boolean }
'reader.status'   -> ReaderStatus    // on change, and every 30 s
'reader.error'    -> { code: string; message: string }
```

### 6.2 Rules for the native side

- **Batching.** Native code drains the reader buffer on its own thread. It groups reads by EPC and emits one `reader.tags` batch every 100 ms. Pushing 400+ tags per second one by one across the bridge freezes the UI.
- **De-duplication.** The JS side keeps a `Map<epc, {firstSeen, lastSeen, rssiBest, count}>` per session. Only the first sighting of an EPC triggers a sound and a classification (§9). Later sightings only update the count and RSSI. This maps 1:1 onto `scan_reads`.
- **Trigger.** Capture the hardware trigger key codes in the main Activity (`onKeyDown` / `onKeyUp`) and forward them as `reader.trigger`. Trigger codes differ between models and firmware, so log the codes on first run on each model. Keep the mapping in the native module, not in JS.
- **Lifecycle.**
  - Call `init` once after sign-in.
  - Call `stopInventory` whenever a scan screen loses focus.
  - Call `free` on lock, sign-out and when the app goes to the background, then `init` again on return.
  - The reader must never keep reading behind the lock screen (S-08).
- **Power.** SC-06 ("Several tags read") offers "lower power to read only the nearest". This sets power temporarily and restores it after the read.
- **Write tag (SC-09, SC-04, TA-*, TA-06).** Steps: select the tag, write the EPC, read it back (verify), then lock with the access password if the company uses locking.
  - Any failure → the error sound and a TA-04 problem row.
  - The EPC to write comes from the server's `epc_sequences` / `print_batch_items.epc_planned`, downloaded with the job. The handheld never invents EPCs.
- **Temperature and battery.** Show the temperature warning in SD-02 and SD-05 when the reader reports overheating. Stop inventory automatically on critical temperature, and show "Scanner disconnected" with Reconnect if the reader drops.
- **Barcode / QR fallback.** Used to mark an asset found when its tag can't be read (A-03), for badge sign-in (S-04), and in "scan to search" (I-06). It uses the same trigger. The mode shows in the status bar (RFID / Barcode / QR).

---

## 7. Local database, offline data and sync

### 7.1 What lives on the handheld (encrypted SQLite)

Local tables mirror the server columns the app needs, using the same names as `DATABASE.md`. Every local row also keeps `server_version` and `updated_at` for sync.

| Local table | From server | Notes |
| --- | --- | --- |
| `branches`, `locations` | §4 | `locations.path` kept as text for subtree queries (`LIKE 'path%'`) |
| `categories`, `sub_categories`, `employees`, `lookup_values`, `tag_types` | §5 | Masters |
| `assets` | §6.1 | Only for the locations in `offline_packages` for this device |
| `asset_tags` | §7.1 | Index on `epc`. This is the lookup used on every read. |
| `audit_tasks`, `tagging_jobs`, `transfers`, `transfer_items`, `checkouts`, `maintenance_schedules` | §7, §8, §10 | Assigned to this user |
| `missing_cases`, `watchlists` | §9 | For "From lost", F-01 and watchlist hits |
| `notifications` | §15.2 | For N-01 |
| `device_profile`, `settings` | §12.1 | Remote settings |
| `offline_packages` | §13.1 | What is downloaded and why (task / manual) |
| `sync_cursors` | §13.2 | One row per stream |
| `scan_sessions`, `scan_reads`, `audit_results` | §8.3–8.5 | Created on the handheld |
| `outbox` | handheld only | Waiting uploads (§7.3) |
| `conflicts` | handheld only | Shown in SY-03 |
| `app_prefs` | handheld only | Text size, sounds, high contrast, auto-lock |

### 7.2 Download (pull)

- **Streams.** Pull these streams in this order: `settings`, `masters`, `locations`, `tasks`, `assets`, `watchlists`.
  - Each uses the keyset cursor in `sync_cursors` (`cursor_updated_at`, `cursor_id`) and returns changed and deleted rows since the cursor, in pages.
- **When.**
  - After sign-in.
  - Every 15 minutes when online and not scanning.
  - On "Sync now".
  - Never during an active scan.
  - Respect the "Wi-Fi only" switch (SY-01).
- **Which assets.** The scope is the locations of assigned tasks (reason `task`, automatic) plus locations the user adds with "Download this location" (reason `manual`, I-02 / I-03 / SY-04). SY-04 shows the size and last refresh, with Refresh now.
- **Expected counts.** The expected count is snapshotted when a session starts, from the local `assets` whose home location is in the chosen location's subtree. It is stored as `scan_sessions.expected_count`.

### 7.3 Upload (push): outbox

Every change made on the handheld is written to its local table **and** to `outbox` in the same SQLite transaction.

```
outbox(id uuid, kind text, entity_id uuid, payload json, created_at, attempts int,
       status: 'waiting'|'sending'|'failed'|'conflict', last_error text)
```

- **Kinds:**
  - `scan_session`: the header, plus its `scan_reads` and `audit_results` when finished or submitted.
  - `tag_bind`.
  - `asset_create`: an unknown tag registered as a new asset.
  - `asset_link_tag`.
  - `move`.
  - `checkout`, `checkin`.
  - `transfer_scan`.
  - `maintenance_log`.
  - `issue`.
  - `missing_confirm`, `found_mark`.
  - `watchlist_hit`.
  - `notification_read`.
- **IDs.** Every entity created on the handheld gets its UUID on the handheld (e.g. `scan_sessions.client_session_id`). Uploads are safe to repeat.
- **Batches.** Up to 500 items per request. Each batch has a `client_batch_id`, which goes into `sync_batches` on the server, and an `Idempotency-Key` header (`idempotency_keys`). A replay returns the stored response.
- **Order.**
  - First-in, first-out per entity.
  - A session header goes before its reads and results.
  - A created asset goes before the tag bind that uses it.
- **Response.** The server returns, per item, `applied`, `rejected` (with a reason) or `conflict`.
  - Applied items leave the outbox.
  - Rejected items show in SY-02 with Retry or Discard (discard asks first).
  - Conflicts go to SY-03.
- **Retry.** On network failure, retry with backoff (30 s, 1 min, 2 min… up to 15 min). The "Waiting to sync" count is the number of outbox rows. It shows on D-01, SY-01, MO-01 and MO-06, and is reported in `devices.pending_upload_count`.

### 7.4 Conflicts (SY-03)

A conflict happens when the server row changed while the handheld was offline: the handheld's `server_version` is older than the server's.
- The server decides automatically where the rules are clear. For example, a scan read is never a conflict, and the latest location move by time wins.
- Otherwise it returns the conflict. SY-03 shows both versions with three choices: **Keep mine**, **Keep server**, or **Send to admin**. The choice is recorded in `sync_conflicts.resolution`.

### 7.5 Limits and blocks

| Situation | Behaviour | Screen |
| --- | --- | --- |
| Offline longer than `device_profiles.offline_limit_hours` (default 72) | Scanning blocked until a sync succeeds | S-07 C |
| App version below the minimum allowed (`apk_releases.min_allowed`) | Blocked until the update installs; unsynced work kept | S-07 D |
| Handheld disabled (`devices.status = disabled`) | Sign-in blocked; waiting data kept encrypted | S-07 B |
| Wipe requested | Upload what is possible, then erase the database and keys | S-07 E |
| Switch branch with items waiting | "Sync and switch": upload first, then download the new branch | MO-02 |
| Sign out with items waiting or an audit on hold | Sign out disabled until sync clears them | MO-06 |

---

## 8. Security

| Area | Rule |
| --- | --- |
| Device identity | During enrolment (S-02), create a key pair in the Android Keystore (hardware-backed where available). Send the public key (`devices.public_key`) and key attestation with the one-time code. Every API request is signed with this key. The server rejects requests from devices that are not `active`. |
| Device integrity (S-01) | Check that the device isn't rooted, the app signature matches the company release key, and the build isn't debuggable. On failure, show S-07 and send telemetry. |
| User sign-in (S-04) | 6-digit PIN, or badge then PIN. **Online:** the server checks the PIN and returns a short-lived access token and a refresh token (`sessions`, `refresh_tokens`). **Offline:** the PIN is checked against a verifier stored in the encrypted database for users who have signed in on this handheld before. After 5 wrong PINs the user is locked for a time (S-07 A). Attempts are recorded and uploaded to `login_attempts`. |
| Data at rest | The SQLite database is encrypted. Its key lives in the Keystore and is never written to storage or logs. Photos, signatures and report PDFs waiting to upload are encrypted too. |
| Data in transit | HTTPS only, with certificate pinning to the API host. No plain HTTP, even in debug builds pointed at production. |
| Auto-lock (S-08, MO-06) | Lock after `device_profiles.auto_lock_minutes` idle (the user can pick a shorter time). The trigger is off while locked, the reader is freed, and the PIN is needed to unlock. |
| Sign-out | Blocked while data is waiting (R6). Clears tokens and the user's offline PIN verifier only if the admin set it to; the data and keys stay on the device for the next user. |
| Wipe | Started remotely from the web admin, which needs a second person. Deletes the database, its key, files and the device key. |
| Logs | Never log EPC lists with asset names, PINs, tokens or personal data. Crash reports are stripped of payloads. |
| Updates (MO-04) | Before installing, check the APK's `sha256` and `signing_cert_sha256` against `apk_releases`. Respect `install_timing` (now / when_idle / next_sign_in). Never install during a scan. |
| Permissions | Ask only for the camera (photos), vibration and network. No location, contacts or storage-wide access. |

After development, run the security review planned for the end of the build, using this table as the checklist.

---

## 9. Audit scan logic

This is the core of SC-03, and it must match the web admin's Audit result page.

### 9.1 Start (SC-01 → SC-02 → SC-03)

1. **Purpose.** `audit` or `assign_tags` (`scan_purpose`).
2. **Location.** Picked from task locations, recent locations or search, or set by scanning a location tag. Record `location_chosen_by` = list / search / location_tag_scan.
3. **Create the session locally.** Set `client_session_id`, `location_id` and `location_path`, `expected_count` (the snapshot), `rfid_power_dbm`, `read_mode` (continuous by default), and `status = scanning`.

### 9.2 Classify each new EPC (first sighting only)

```
tag = asset_tags where epc = read.epc and state = 'active'
if epc is a location tag                       -> location_tag (ignore in counts; may confirm the location)
else if tag is null and epc is a known printed tag (print_batch_items) -> not_assigned
else if tag is null                            -> unknown
else asset = tag.asset
  if asset has an open missing_case             -> found_from_lost
  else if asset home location is in the scanned subtree -> found
  else                                          -> misplaced (home_location_id = asset's home)
```

At **Finish audit**, every expected asset not found becomes `missing`.

Live counts on the ring and tabs:
- **X** = found
- **Y** = expected
- **%** = found / expected × 100, which is `found_pct`
- Tabs: Found, Missing (expected − found, shown while scanning as "not yet seen"), Unknown, Misplaced, From lost.

Results are written to `scan_reads` (one row per EPC) and, at finish, to `audit_results` (one row per expected asset plus each extra).

### 9.3 Decisions per status (SC-03 decision sheets)

| Status | Choices | Writes `audit_results.action_taken` |
| --- | --- | --- |
| Missing (`SC03a`) | Confirm, or Confirm all; Find (opens SC-08) | `confirmed_missing`; creates or updates a `missing_case` |
| Unknown, existing asset (`SC03b`) | Assign the tag to an untagged asset (searched or picked) | `linked_existing_asset`, `linked_asset_id` |
| Unknown, new asset (`SC03c`) | Register a new asset: name, category, sub-category, department (default = the location being scanned) | `created_new_asset`, plus an `asset_create` outbox item |
| From lost (`SC03d`) | Mark Found or Misplaced, and pick the department (default = the location being scanned) | `marked_found` / `marked_misplaced`, `action_location_id` |
| Misplaced (`SC03e`, also A-04) | Change its department to here (default = the location being scanned), or keep its home and flag it to return | `department_changed` / `flagged_to_return` |
| Unknown, not ours | Report or ignore (SC-07) | `reported` / `ignored`, plus an `unknown_tags` row |

`pending_action_count` = unconfirmed missing + unassigned unknown + unresolved misplaced + unresolved from lost. The red badge on each tab is its share of this count.

### 9.4 Finish, report and submit (SC-10)

1. **Finish audit** stops the reader and sets `finished_at`, `duration_seconds` (pauses excluded) and `status = on_hold`. It then generates the report (`report_generated_at`).
2. The report shows:
   - % ring, X of Y found, tags read, time, auditor and handheld.
   - What was decided for each status.
   - Items still needing a decision, each linking back to its tab.
   - A note for the reviewer.
   - "I confirm this report is correct".
3. **Confirm and submit** is enabled only when `pending_action_count = 0` and the tick is set. It sets `report_confirmed_by`, `report_confirmed_at`, `submitted_at` and `status = submitted`, then queues the upload.
4. **Keep on hold** leaves it `on_hold`. It shows on D-01 ("My audits"), and the user can't sign out until it is resolved (MO-06).
5. After review in the web admin, the status becomes `approved` or `rejected`. A rejected audit comes back as a notification (N-01) and A-07 with the comment and **Re-audit**.

### 9.5 Assign tags (SC-04, TA-01…TA-06)

- **Scope (TA-01).** Category, sub-category, location or print batch, with the untagged count.
- **Method (TA-02).**
  - Bind a pre-printed label: scan its barcode, then read the tag.
  - Encode a blank tag: SC-09.
  - Scan the asset QR, then the tag.
- **Loop (SC-04 Live).**
  - A current asset card with Skip.
  - Each trigger pull reads or writes one tag, verifies it and locks it, then plays the bound sound.
  - Tabs: Assigned, Still to tag, Skipped, Problems.
- **Problems (TA-04).** Tag already used, wrong tag type, write failed, weak read.
- **Summary (TA-05).** Bound, skipped and problem counts, then sync.
- **Each bind** writes `asset_tags` (`bind_method` from `tag_bind_method`), updates `assets.tag_state`, and adds an `asset_history` event `tag_bound`.
- **Replace (TA-06).** The old tag becomes `replaced` (kept as an alias). The new tag becomes `active`. Event `tag_replaced`.

---

## 10. Screens by module

For each screen: what it **reads** from the local database, what it **writes** (always local first, plus an outbox item), and the details that are easy to miss. The screenshot and design file show the layout and states.

Every list screen needs:
- **Empty**: a short message and the next action.
- **Loading**: a skeleton, only when reading from the API online.
- **Offline**: show local data and the date of the offline data.

### M0 · Start and security

| ID | Reads | Writes / actions | Notes |
| --- | --- | --- | --- |
| S-01 | Device key present, integrity result, app version, reader detected | Telemetry | Routes to S-02 (not enrolled), S-03 (pending), S-07 (blocked) or S-04 |
| S-02 | — | Enrol request: code or QR payload, serial, model, public key, attestation | Scan the QR from web Devices › Enrol, or type the one-time code (expires in 15 min) |
| S-03 | Device status | Refresh | Shows the serial number and "Ask your admin to approve" |
| S-04 | Recent users on this handheld | Sign-in (online or offline), login attempt | Badge scan picks the user; PIN pad with attempts left |
| S-05 | PIN rules | New PIN (sent to the server; offline verifier updated) | First sign-in and after a reset |
| S-06 | `user_scopes` ∩ `allowed_branch_ids`, offline size per branch | Selected branch; starts the download | Only allowed branches |
| S-07 | Reason state A–E | Per state: Switch user / Check again / Sync now / Install update / none | See §7.5 |
| S-08 | Signed-in user | Unlock with PIN | Trigger off; reader freed |

### M1 · Global · M2 · Scanner device

| ID | Reads | Writes / actions | Notes |
| --- | --- | --- | --- |
| G-01, G-02, SD-01 | Reader status, unread count, outbox count | Navigation | §5.1 |
| G-03 | Network, sync, battery, release, reader | Banner action | §5.2 |
| G-04 | Prefs | — | §5.3 and §5.4. Also drives the sound engine. |
| SD-02 | Reader info and status | Open scanner, Test read, Reconnect, Scanner settings | Bottom sheet |
| SD-03 | — | `Reader.init`, self-test, reconnect | Built-in reader only |
| SD-04 | Profile defaults plus overrides | RFID power (dBm), session, target, beep volume, vibration, trigger hold or toggle, barcode types | Admin-locked fields are read-only |
| SD-05 | Reader status | Step-by-step fixes: not connected, low battery, overheating, no tags read | |

### M3 · Dashboard

| ID | Reads | Writes / actions | Notes |
| --- | --- | --- | --- |
| D-01 | Tasks, sessions, assets, missing cases, outbox, watchlist hits | Customize, filters (Today / Week / Month, branch) | 11 cards, 4 charts, 5 lists, "My audits", quick actions; every element opens its page. "Waiting to sync" opens SY-01. |
| D-02 | The rows behind the chosen card | Sort, filter | Exactly the items that make up the number |
| D-03 | Location tree with coverage %, last audit, next due | Start audit here (SC-01, pre-filled) | |
| D-04 | Missing and misplaced by location and age | Open the Signal finder | |
| D-05 | Own sessions, scans, accuracy, scans per hour | — | 7- and 30-day charts |
| D-06 | Layout | Show, hide and reorder; saved to `dashboard_layouts` | |

### M4 · Inventory

| ID | Reads | Writes / actions | Notes |
| --- | --- | --- | --- |
| I-01 | Recent items, offline data date | — | By location · By category · Search |
| I-02 | Location tree with counts, last audit, coverage | Download this location (`offline_packages` reason manual) | Branch › Building › Floor › Room › Rack |
| I-03 | Assets, sub-locations, audits, info | Start audit here, Find missing here, Scan location tag | Tabs |
| I-04 | Categories with counts and tagged % | — | |
| I-05 | Assets in any scope | Sort, group | Must scroll smoothly at 1,000+ rows (FlashList, paged queries) |
| I-06 | Code, name, serial or EPC search | Scan to search (RFID or barcode) | Recent searches |
| I-07 | Lookup values | Filter state | Status, tag state, custodian, last seen, last audited, condition |
| I-08 | Asset with tags, history, audits, photos and documents (view only) | Locate (SC-08), Replace tag (TA-06), Move (MV-01), Check out (CO-01), Report issue (I-09) | |
| I-09 | — | `asset_issues` with photo and note | Types from `issue_type` |

### M5 · Scan

| ID | Reads | Writes / actions | Notes |
| --- | --- | --- | --- |
| SC-01 | Task locations, recent locations, expected or untagged counts | Purpose and location chosen | Tools: Look up, Find asset, Write tag. The Next button shows purpose, location and count. |
| SC-02 | Locations | — | Search, scan the location tag, task locations, recent, offline flag |
| SC-03 | Session, live map | `scan_sessions`, `scan_reads`, `audit_results` | §9.1–9.4. The ring and button are one control: Start → Scanning… with % and "X / Y found". Pause / Resume. |
| SC-04 | Job, asset queue | `asset_tags`, `assets.tag_state`, history | §9.5 |
| SC-05 | Asset by EPC or barcode | Locate, Move here, Replace tag, Report issue | Home vs read-in location, last seen, custodian |
| SC-06 | Reads in the last burst, by RSSI | Pick one; lower power to read only the nearest | |
| SC-07 | — | Bind to an untagged asset, report (`unknown_tags`), ignore | |
| SC-08 | Target EPC(s) | `watchlist_hit` / found mark | Signal ring follows the RSSI, with faster beeps when closer. One asset, or the missing list. |
| SC-09 | Planned EPC | Write, verify, lock | §6.2 |
| SC-10 | Session and results | Confirm and submit, or keep on hold | §9.4 |

### M6 · Tasks and task flows

| ID | Reads | Writes / actions | Notes |
| --- | --- | --- | --- |
| T-01 | Assigned tasks of all types | — | List or calendar toggle; tabs Today, Upcoming, Overdue, Done; filter by type; group by location |
| T-02 | Task with scope, due date, assigned by, notes, attachments | Start or Continue (opens the right flow) | |
| A-03 | Asset quick card | Mark found by barcode / QR, note, photo | |
| A-07 | Session review status | Re-audit (new session linked to the task) | Waiting for approval, Approved, or Rejected with comment |
| TA-01 … TA-06 | Jobs, print batches | §9.5 | |
| F-01 | Missing cases and watchlists for my location, by last seen | Open the finder | |
| F-03 | — | Found (choose location) or "not found here" note | `recovery_method` |
| TR-01 | Transfers, outgoing and incoming | — | |
| TR-02 | Transfer items | `transfer_scan` (out); extra or missing shown | |
| TR-03 | Transfer items | `transfer_scan` (in); discrepancies flagged with `transfer_item_result` | |
| CO-01 | Employees | `checkouts`: badge scan or pick, assets, due date, signature | |
| CO-02 | Open checkouts | Check in with condition | |
| MV-01 | — | `movements` (`mobile_move`): scan the destination tag, scan assets, confirm | |
| MT-01 | Maintenance schedule | `maintenance_logs`: notes, photos, next due date | |

### M7 · Calendar

| ID | Reads | Writes / actions | Notes |
| --- | --- | --- | --- |
| CA-01 | Tasks by date | — | Dots per task type, legend, today marked, overdue in red |
| CA-02 | Tasks by week | — | One row per day with task chips |
| CA-03 | Tasks of the day | Open or start | |
| CA-04 | — | Filters: type, location, status | |

### M8 · Reports (view only, offline)

All reports are computed from local data for my branches and the chosen period. There is no export (D4). The numbers must agree with each other across reports, e.g. R-04 totals and R-02 averages use the same sessions.

| ID | Shows |
| --- | --- |
| R-01 | Report list with period and location filters |
| R-02 | My sessions: date, location, found %, status |
| R-03 | One session: expected, found, missing, misplaced, unknown, with item lists |
| R-04 | Coverage % and last audit per location |
| R-05 | Missing counts and value per age band, by location |
| R-06 | Tagged % by category and location |
| R-07 | Scans, audits and tags bound per day |

### M9 · Sync and offline

| ID | Reads | Writes / actions | Notes |
| --- | --- | --- | --- |
| SY-01 | Status, last sync, outbox by kind | Sync now, Wi-Fi only switch | |
| SY-02 | Outbox rows | Retry, discard (asks first) | |
| SY-03 | Conflicts | Keep mine / Keep server / Send to admin | §7.4 |
| SY-04 | `offline_packages` | Refresh now, remove a manual location | Size and last refresh |

### M10 · Notifications

| ID | Reads | Writes / actions | Notes |
| --- | --- | --- | --- |
| N-01 | `notifications` (channel handheld or in_app) | Mark read, mark all read | Grouped Today / Earlier; All / Unread tabs. Each opens its page from `payload.link`: new task → T-02, rejected audit → A-07, watchlist hit → SC-08, transfer arriving → TR-03, app update → MO-04, sync conflicts → SY-03, overdue return → CO-02, audit approved → R-03. |

Delivery: notifications arrive with the `tasks` and `settings` streams on each sync. Add push (FCM) later if wanted, and keep the pull as the fallback.

### M11 · More and settings

| ID | Reads | Writes / actions | Notes |
| --- | --- | --- | --- |
| MO-01 | User, outbox count, unread count, release | — | Groups: Work (Calendar, Reports, Sync, Notifications), This handheld (Scanner, App settings), Support (Help, About); Lock or sign out |
| MO-02 | User, role, permissions, branches | Switch branch ("Sync and switch" when items are waiting) | Role and rights are changed only in the web admin |
| MO-03 | `app_prefs` | Text size, sounds, beep on each new tag, vibration, volume, high contrast, keep screen on while scanning, reset | Language fixed to English. Scanner power links to SD-04. |
| MO-04 | `apk_releases` for this device, device info | Install now, Restart app | Installs by itself when idle and charging; never during a scan. Shows device ID, model, serial, Android version, reader firmware, enrolled date. |
| MO-05 | Bundled how-tos | Open the task; Report a problem (uploads logs and device ID) | 8 topics with step pictures, filter chips |
| MO-06 | Outbox, on-hold sessions | Lock now (S-08), auto-lock time, Sync now, Sign out with confirmation | Sign out disabled while anything is waiting (R6) |

---

## 11. API the app calls (summary)

A proposed shape, to be finalised with the backend. All routes are under the mobile API. Every request carries:
- the device signature;
- the user token (except enrolment and sign-in);
- an `Idempotency-Key` on every write.

| Area | Endpoints |
| --- | --- |
| Device | `POST /device/enrol` · `GET /device/status` · `POST /device/telemetry` |
| Auth | `POST /auth/pin` (badge or user plus PIN) · `POST /auth/refresh` · `POST /auth/pin/change` · `POST /auth/signout` |
| Pull | `GET /sync/{stream}?cursor=&limit=` for settings, masters, locations, tasks, assets, watchlists · `POST /sync/packages` (add or remove a manual location) |
| Push | `POST /sync/batches` (outbox items, returns a result per item) · `POST /sync/conflicts/{id}/resolve` |
| Files | `POST /files` (photos, signatures, report PDF; virus-scanned on the server) |
| Tagging | `GET /tagging/jobs/{id}/epcs` (planned EPCs to write) |
| Releases | `GET /releases/current` · `GET /releases/{id}/apk` |
| Support | `POST /support/report` (logs plus device ID) |

Scans, binds, moves and the rest all travel through `/sync/batches`. There is one write path, so offline and online behave the same way.

---

## 12. Build order and Antigravity prompts

Build in this order. Each phase ends with its checks passing on a C72 (and a C66 if available).

| Phase | Builds | Why here |
| --- | --- | --- |
| P1 | Project, theme, shell, navigation (M1) | Every screen sits inside it |
| P2 | Chainway reader module and sounds (M2, G-04) | Everything scans |
| P3 | Local database, pull streams, outbox and upload | Every screen reads and writes locally |
| P4 | Start and security (M0) | Needs P1–P3 |
| P5 | Scan (M5): audit engine, assign engine, report | The core |
| P6 | Inventory (M4) | Uses P3 data and P5 tools |
| P7 | Tasks and task flows (M6) | Reuses the P5 engines |
| P8 | Dashboard (M3) | Needs data from P5–P7 |
| P9 | Calendar (M7) and Reports (M8) | Read-only views |
| P10 | Sync screens (M9), Notifications (M10), More and settings (M11) | Finishing |
| P11 | Security review and device acceptance (§8, §13) | Before release |

### Prompts

Paste one at a time. Each assumes the pack is unzipped into the repo, so this file is at `docs/mobile/MOBILE_APP.md`.

**P1 · Shell**
> Read docs/mobile/MOBILE_APP.md sections 2–5 and open the screenshots G01-Shell and G-States in docs/mobile/screenshots. Create the React Native Android project in TypeScript with the folder layout in section 3. Build the theme tokens from section 4 and the shared components it lists. Build the App header, Scanner status bar (fed by a fake reader for now), Bottom navigation with the raised Scan button, back header and the banner system (G-01, G-02, SD-01, G-03), plus placeholder screens for every route in section 5.5. Match the designs exactly. Done when every route opens from the navigation and every banner state can be shown.

**P2 · Reader**
> Read docs/mobile/MOBILE_APP.md sections 5.3, 5.4 and 6, and the screenshots SD02-Panel, SD03-ReaderCheck, SD04-Settings, SD05-Troubleshoot and G04-Trigger. Write the native Android module for the built-in Chainway reader with exactly the JS interface in 6.1 and the rules in 6.2, using the Chainway SDK that matches the handheld. Add the sound and vibration engine from 5.4 and the trigger handling from 5.3. Build SD-02 to SD-05 and connect the status bar to the real reader. Done when, on the handheld, a continuous read of 300 tags shows a smooth live count with no duplicate beeps, and trigger, power, session, Test read and Reconnect all work.

**P3 · Data and sync**
> Read docs/mobile/MOBILE_APP.md section 7 and docs/DATABASE.md sections 4–10, 12 and 13. Build the encrypted local SQLite database with the tables in 7.1, the pull streams with keyset cursors in 7.2, and the outbox, batch upload, idempotency, retry and conflict handling in 7.3–7.4. Write each write path as a repository function that saves locally and adds an outbox item in one transaction. Done when 100,000 assets download and page smoothly, uploads replayed twice create no duplicates, and the app works fully in flight mode.

**P4 · Start and security**
> Read docs/mobile/MOBILE_APP.md sections 7.5 and 8, and the screenshots S01 to S08. Build S-01 to S-08 with device enrolment (Keystore key pair, signed requests), online and offline PIN sign-in, badge sign-in, PIN change, branch choice, all five blocked states and auto-lock. Done when every row of the security table in section 8 is true on the handheld.

**P5 · Scan**
> Read docs/mobile/MOBILE_APP.md section 9 and the M5 rows of section 10, and open every SC* screenshot. Build SC-01 to SC-10. The audit scan is one screen: the ring and the Start button are one control, and status tabs with live counts sit below. Implement the classification in 9.2, the decision sheets in 9.3, and the report and submit rules in 9.4. Build the assign engine in 9.5 with write, verify and lock. Done when a real room audit produces the same Found, Missing, Unknown, Misplaced and From-lost counts as the web Audit result, and submitting is impossible while anything is pending.

**P6 · Inventory**
> Read the M4 rows of docs/mobile/MOBILE_APP.md section 10 and the I01 to I09 screenshots in docs/mobile/screenshots. Build I-01 to I-09 from local data, including Download this location, scan to search, the filter sheet and the asset detail actions linked to the P5 tools. Done when a 1,000-asset room list scrolls smoothly and search by code, name, serial and EPC works offline.

**P7 · Tasks**
> Read the M6 rows of docs/mobile/MOBILE_APP.md section 10 and the T01, T02, A03, A07, TA*, F*, TR*, CO*, MV01 and MT01 screenshots in docs/mobile/screenshots. Build every task type, reusing the P5 audit and assign engines and the finder. Done when each task type can be started from T-02, finished offline, and uploaded correctly.

**P8 · Dashboard**
> Read the M3 rows of docs/mobile/MOBILE_APP.md section 10 and the D01 to D06 screenshots in docs/mobile/screenshots. Build the dashboard with all 11 cards, 4 charts and 5 lists from local data, each opening its detail page, plus customisation saved to dashboard_layouts. Done when every number on D-01 matches the list it opens.

**P9 · Calendar and reports**
> Read the M7 and M8 rows of docs/mobile/MOBILE_APP.md section 10 and the CA* and R* screenshots in docs/mobile/screenshots. Build CA-01 to CA-04 and R-01 to R-07 from local data, view only. Done when report numbers agree with each other and with D-01 for the same period.

**P10 · Sync, notifications, more**
> Read the M9, M10 and M11 rows of docs/mobile/MOBILE_APP.md section 10 and the SY*, N01 and MO* screenshots in docs/mobile/screenshots. Build SY-01 to SY-04, N-01 (each notification opens its page) and MO-01 to MO-06, including Sync and switch branch, the app settings applied app-wide (text size, high contrast, sounds), install update, help topics and the sign-out block. Done when sign-out is impossible with items waiting and every MO-03 setting changes the whole app.

**P11 · Review**
> Go through docs/mobile/MOBILE_APP.md section 8 line by line against the code and list any gaps with file and line. Then run the device acceptance tests in section 13 and report each as passed or failed.

---

## 13. Device acceptance tests (the Done stage)

Run on a real C72 (and a C66 if available) with production-like data.

1. Enrol a new handheld, approve it in the web admin, and sign in with a PIN and with a badge.
2. Switch to flight mode. Sign in offline, audit a room of about 1,000 assets, resolve every status, confirm the report, and submit. Turn the network on and check the web Audit result matches exactly.
3. Pull the trigger repeatedly during a continuous read: no duplicate beeps, no freeze, and counts are correct.
4. Assign 50 tags by each of the three methods. Check each EPC was written, verified and locked, and that the problems show in TA-04.
5. Kill the app mid-audit and reopen it. The session resumes with its counts intact.
6. Upload the same batch twice (simulate a timeout). There are no duplicates on the server.
7. Change an asset on the web while the handheld, offline, also changes it. The conflict appears in SY-03 and each choice works.
8. Leave the handheld idle: it auto-locks and the trigger is off. Five wrong PINs lock the user.
9. Try to sign out and to switch branch with items waiting. Both are blocked until sync.
10. Install an update from MO-04. Waiting items survive and the version changes.
11. Disable and then wipe the handheld from the web admin. Check S-07 B and E.
12. High contrast and Extra large text: every screen stays readable with nothing cut off.

---

## 14. Open items

| # | Item | Affects |
| --- | --- | --- |
| O4 / O8 | Final ZPL formats per tag, and whether EPCs come from the asset code or are factory-encoded (from DATABASE.md) | SC-09, SC-04, TA-02 |
| M1 | Exact Chainway SDK version for your C72 / C66 firmware, and the trigger key codes per model | §6 |
| M2 | Whether the company locks tags with an access password, and who holds it | SC-09, TA-06 |
| M3 | Push notifications (FCM) or pull on sync only | N-01 |
| M4 | Whether the offline PIN verifier is kept after sign-out for faster next sign-in | §8 |
| M5 | Backend choice. DATABASE.md is written for Postgres; if it changes, the sync API in §11 stays the same. | §7, §11 |
