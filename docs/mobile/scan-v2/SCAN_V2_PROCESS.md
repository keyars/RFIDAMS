# Scan Module v2 — Audit, Assign and Verify Process

8 Dec 2026 · Keyar

The Scan module moves to one simple path: **pick what to do, pick where, scan, then act on the list**. Assigning tags now happens straight from the scan list, and a single asset can be verified without picking a location.

## Why the Scan module is changing

Testing the built app showed five problems in the current Scan flow:

| # | Problem in the current build | Fix in v2 |
| --- | --- | --- |
| 1 | Choosing a location is slow: the list isn't grouped, and a location can also be set by its RFID tag, which confuses people. | A list of all locations, grouped under their parent, with counts. Plus search, and a **QR code** scan only. |
| 2 | Checking one asset needs a location and a whole scan session. | A separate **Verify asset** option that needs no location. |
| 3 | The big progress ring takes half the screen, so the list of what was read gets little room. | A **small** ring at the top. The tabs and the list get most of the screen. |
| 4 | Unread or unassigned tags show as "unknown" with no easy way to act on them. | The list shows the **asset name** for assigned tags and the **tag code** for unassigned ones. |
| 5 | Assigning tags is a separate flow with its own screens (TA-01 to TA-03, SC-04). | Tags are assigned from the scan list: **choose the asset, link the tag**. Untagged assets show in **light grey**. Tagged assets can have their tag changed. |

## The new flow at a glance

![The new flow at a glance](scan-v2-flow.png)

Audit and Assign share one location step; Verify skips it. Audit, Assign and Verify all use the same Link tag sheet to put a tag on an asset.

## Step 1 · Scan hub: choose what to do

The Scan button (bottom navigation, status bar or hardware trigger from Dashboard, Inventory and Tasks) opens one screen with three large choices. Nothing is read until a choice is made.

| Choice | What it is for | Next step |
| --- | --- | --- |
| **Audit a location** | Count every asset in a location and sort out what's missing, extra or misplaced. Tags can also be assigned while auditing. | Choose location (Step 2) |
| **Assign tags** | Link new RFID tags to the assets of a location, or change a tag on an asset. | Choose location (Step 2) |
| **Verify an asset** | Check one asset the auditor is standing next to: is it the right asset, is it where it should be? | Straight to scanning, no location |

Under the three choices, the hub shows:

- **My tasks today**: audit and tagging tasks due today. Tapping one skips Step 2, because the task already has its location.
- **Continue**: a scan that was paused or kept on hold, with its location and progress (for example "Audit · Floor 3 · IT Store · 742 of 1,000").

Pulling the hardware trigger on the hub starts **Verify an asset**, because that is the one choice that needs nothing else.

## Step 2 · Choose the location

Audit and Assign both need a location. One screen offers three ways to choose it, and the choice is always shown in a bar pinned at the bottom with the **Start** button.

### Three ways to choose

1. **Browse the list** (the default view): every location the auditor may use, grouped under its parent.
2. **Search**: type part of a name or code ("304", "IT Store", "LOC-0412"). Results show the full path, e.g. *Dubai HQ › Building A › Floor 3 ›* **Room 304**.
3. **Scan the location QR code**: a QR button in the search bar, or the trigger on this screen, reads the QR label on the door or rack with the handheld's 2D reader. Only QR codes are used for locations. RFID location tags and barcodes aren't used here.

### How the list is laid out

The list is flat and easy to scan with the thumb, not a tree to drill into:

- **Group header** = the parent location's full path, kept on screen while scrolling (sticky), e.g. *Building A › Floor 3*. Tap the header to fold or unfold the group.
- **Rows** = the locations inside that parent. Each row shows:
    - the location name and code;
    - the **asset count**, including everything inside it ("128 assets");
    - for **Audit**: when it was last audited ("Audited 12 days ago" or "Never audited"), in red when overdue;
    - for **Assign**: how many assets still have no tag ("23 not tagged of 128"), in grey;
    - a task badge when it is in one of the auditor's tasks ("Task · due today");
    - a small › when it has sub-locations, to see them as their own group.
- **On top, before the groups**: *My task locations* and *Recent*, three rows each, so the usual choice is one tap away.
- **Filter chips** under the search bar: *All*, *My tasks*, *Not audited 30+ days* (Audit), *Has untagged assets* (Assign).
- **Branch switch** in the header when the auditor has more than one branch.

### Choosing a parent or a room

Any level can be chosen. Choosing a parent (e.g. *Floor 3*) covers every location inside it. The bottom bar then says so: "Floor 3 · 6 rooms · 980 assets". The Start button reads **Start audit** or **Start assigning**, and stays disabled until a location is chosen.

### Location QR scan results

| What was read | What happens |
| --- | --- |
| A location QR in the auditor's branch | The location is chosen; the list jumps to it and highlights it. |
| A location in a branch the auditor can't use | "This location is in Sharjah DC. You don't have access to it." Nothing is chosen. |
| A QR that isn't a location (an asset label) | "That's an asset label. Scan the QR on the door or rack." |
| Nothing readable | "Couldn't read the code. Move closer and try again." |

## Step 3a · Audit scanning

The audit runs on one screen. A compact progress strip sits at the top, and the tabs and list take the rest of the screen.

### Progress strip (about 96 px tall)

- **Left:** a small ring (72 px) that is also the Start / Pause button. It shows a play icon before starting, the % while scanning, and a pause icon when paused. The hardware trigger does the same.
- **Right:** "**950 of 980 found**", with a second line "1,007 tags read · 2:08 · Scanning" (or "Paused").
- The ring and the counts update live. Nothing else moves, so the list below stays readable while scanning.

### Status tabs with counts

The six tabs sit in two rows of three, so none is hidden. Each shows its count, and a red dot when items in it still need a decision.

| Tab | Who is in it | How each row looks |
| --- | --- | --- |
| **Found** | Tagged assets of this location that were read | Asset name, code, where inside the location, "just now" |
| **Missing** | Tagged assets of this location not read yet | Asset name, code, last seen date |
| **Not tagged** | Assets of this location that have no tag. Each needs a decision before submit: tag it now, seen with no tag, or not here | **Light grey row**, asset name, code, "No tag" chip |
| **Unknown tags** | Tags read that belong to no asset, read with a strong signal. Weak reads (probably the next room) fold under "Far away" and need no decision | The **tag code** (e.g. `E280 6894 0000 4012 3F21`), signal bars, "Not assigned" |
| **Misplaced** | Tagged assets that belong to another location, read with a strong signal. Weak reads (probably through a wall) fold under "Maybe next door" and need no decision | Asset name, "Belongs to Room 309" |
| **From lost** | Assets marked missing earlier, now read here | Asset name, "Missing since 3 Oct" |

Each list has newest first by default, a search box, and a sort (name, code, signal). The list never jumps while the auditor is reading a row: new reads collect under a "12 new · show" pill.

### Acting on a row

Tapping a row opens a bottom sheet with the actions for that status:

| Status | Actions |
| --- | --- |
| Missing | **Confirm missing**, or **Confirm all missing** at the top of the tab. **Find it** opens the signal finder. |
| Not tagged | **Assign a tag** (Step 4), **Seen, no tag yet** (tap, or scan its QR or barcode label), or **Not here** (counts as missing). |
| Unknown tag | **Assign to an asset** (Step 4), or **Not ours, ignore**. |
| Misplaced | **Move it here** (change its location to the one being audited), or **Flag to return** to its own location. |
| From lost | **Mark found here** (location = the one being audited), or **Mark misplaced**. |
| Found | **Change tag** (Step 4), or view the asset. |

The auditor can act on rows while the scanner keeps reading, or pause first. Rows that are done show a small tick and move to the bottom of their tab.

### Bottom bar

**Finish audit**, always visible. While items still need a decision, the bar shows "14 to decide" beside it.

## Step 3b · Assign tags, and Step 4 · linking a tag to an asset

Assigning works the same way everywhere: **choose the asset, then link the tag**, or pick a tag code that was read and choose its asset. The **Assign tags** choice opens a screen built for this. The same sheets also work from the **Not tagged** and **Unknown tags** tabs of an audit.

### Assign tags screen

- **Progress strip:** the same small ring, showing "**82 of 120 tagged**", with a second line "6 assigned now · 4 new tags read".
- **Tabs:**

| Tab | Who is in it | How each row looks |
| --- | --- | --- |
| **Not tagged** (opens first) | Assets of the location with no tag | Light grey row, asset name, code, "No tag" |
| **New tags** | Tags read near the handheld that belong to no asset | Tag code, signal bars, nearest first |
| **Tagged** | Assets that already have a tag | Normal colour, asset name, tag code ending ("… 3F21") |
| **Assigned now** | Assets linked in this session | Normal colour, purple "Assigned now" chip, Undo |

### Colours in every asset list

| Look | Meaning | Tap does |
| --- | --- | --- |
| Light grey row, "No tag" chip | The asset has no tag yet | **Assign a tag** |
| Normal white row, green tag icon | The asset has a tag | **Change tag** |
| Purple "Assigned now" chip | Linked in this session | Undo (within the session) |
| Amber "Tag will be replaced" | Shown in the confirm step of a change | — |

### Way 1 · Asset first (the main way)

1. Tap a grey asset. A sheet opens: "Assign a tag to **Dell Latitude 5440** · AST-000431".
2. The sheet says: "Hold the handheld close to the new tag and pull the trigger." The reader switches to short range, so only the nearest tag is read. During an audit, the continuous reading pauses while this sheet is open.
3. The tag code appears with "Nearest tag". If no tag is clearly stronger than the next, the closest ones show, strongest first, and the auditor picks one. Locate beeps on the picked tag so the auditor can check it's the one on this asset. Tags already read in **New tags** are listed underneath, so one can be picked without reading again.
4. **Assign**. The row turns white with "Assigned now", a success beep sounds, and the counts update.

### Way 2 · Tag first

1. Tap a tag code in **New tags** (or **Unknown tags** during an audit).
2. A tag code means nothing on its own, so the sheet shows its **last 6 characters large**, as printed on the label, and a **Locate** button that beeps faster as the handheld nears that tag. The auditor confirms which physical tag it is before linking.
3. A sheet opens: "Assign tag `… 4012 3F21` to". It lists the assets of this location: **grey untagged ones first**, then tagged ones in normal colour marked "Has a tag · will be replaced".
4. A search box finds any asset in the branch by name, code or serial. Assets from another location show their location.
5. Pick the asset, then **Assign**. For a tagged asset, the confirm step shows "Replace tag" (below).

### Change a tag on a tagged asset

1. Tap a tagged asset, then **Change tag**.
2. Pick the reason: **Damaged**, **Fell off or lost**, **Wrong tag**, **Other** (note).
3. Read the new tag (as in Way 1), or pick one from **New tags**.
4. Confirm: "The old tag `… 3F21` stops working for this asset." **Replace tag**. The old tag is kept in the asset's history.

### Checks before any link

| What is found | What happens |
| --- | --- |
| The tag already belongs to another asset | Blocked by default: "This tag is on HP LaserJet M404 (AST-001947)." Option **Move tag to this asset** asks again, and leaves the other asset untagged. |
| The tag was retired or reported lost | Blocked: "This tag was retired. Use another tag." |
| The tag type isn't allowed for this category | Blocked, naming the allowed tag type. |
| The asset is checked out, in maintenance or disposed | Warning with the status; the auditor can still go ahead, except for disposed assets. |

During an audit, an asset that gets a tag counts as **Found** at once, and its tag leaves **Unknown tags**.

## Large locations · how tags get linked

A location can hold 10,000 assets with none tagged. Finding each asset in a list or by search would take roughly 10–15 seconds per asset, 30–40 hours for 10,000. So **Assign tags first asks how the tags are labelled**, and the auditor never scrolls or searches a list of thousands.

| Method | Use it when | On the handheld | Rough time for 10,000 |
| --- | --- | --- | --- |
| **Printed labels** (recommended) | Labels are printed from the web admin with each asset's name and code. Each label's tag code is linked to its asset when it is printed. | Stick each label on the asset named on it. Then a continuous read of the location marks every label it sees as **applied**: no tapping per asset. | About 8 h, almost no screen work |
| **Barcode, then tag** | The asset has a barcode or QR label, and each new tag has its own barcode and/or QR printed on it | Pull the trigger on the barcode: the asset opens. Pull it again on the barcode or QR printed on the new tag: linked, with an exact match. RFID reading at short range stays as a fallback for a damaged label code. | About 14 h |
| **One at a time** | Blank tags and no barcode on the asset | The app shows one asset card at a time, ordered by aisle, rack and shelf. Stick the tag, pull the trigger, the next asset appears. **Skip** moves an asset to the end. | Walking pace |
| **Pick from the list** | A few untagged assets only | The Not tagged list (SV-04), as before | — |

### Rules for lists at this size

- Lists of assets are grouped by the sub-locations inside the chosen location (aisle, rack, shelf), each with its count. The auditor opens one group, never a flat list of thousands.
- Search uses a number keypad for the last 4–6 digits of the asset code, or a barcode scan. It runs on the handheld's offline data, and only the rows on screen are drawn.
- Choosing the tag first and then its asset stays limited to the handful of tags read nearby.
- After a printed-label sweep, anything not read shows as **Printed, not applied**, grouped by sub-location, so the auditor goes straight to the few that were missed.
- A printed label read in this location whose asset belongs to another location shows under **Wrong place**: either the label went on the wrong asset or the asset is misplaced.
- A tag label can carry a barcode, a QR code or both, encoding the tag's own code. Scanning it with the 2D reader identifies exactly that tag, so it is offered wherever a tag is linked (asset first, tag first, change tag, verify) and beats reading the nearest tag by RFID, which can pick up a neighbour's label.

## Step 3c · Verify an asset

Verify checks one asset the auditor is standing next to. It needs **no location** and **no session**: point, pull the trigger, see the answer.

### Flow

1. The screen opens ready: a picture of the handheld and "Point at the asset's tag and pull the trigger." The reader is set to short range, so only the nearest tag is read. A **Scan QR or barcode** button covers labels whose tag can't be read.
2. The handheld reads the nearest tag and shows the result in about a second.
3. After acting on the result, pulling the trigger again verifies the next asset. The last 10 verified show in a small list at the bottom.

### Results

| What was read | The screen shows | Actions |
| --- | --- | --- |
| A tag of an asset in good standing | Green **Verified**, asset name, code, photo, category, home location, custodian, status, last seen | **Confirm it's here** (asks "Is it in Room 304?": Yes records it there, No picks the real location), **It's somewhere else** (choose its real location), **Report issue**, **Open asset** |
| A tag of an asset in another location's records | Amber "Belongs to Room 309" | **Move it to my location** (choose location), **Flag to return** |
| A tag of an asset marked missing | Blue "Missing since 3 Oct · found now" | **Mark found** (choose location) |
| A tag of an asset that is checked out, in maintenance or disposed | Amber status with who or why | **Open asset** |
| A tag that belongs to no asset | Grey **Tag not assigned** and its code | **Assign to an asset** (Way 2 sheet), **Ignore** |
| Several tags equally close | The tags, nearest first, with their asset names | Pick one |
| Nothing | "No tag found. Move closer and try again." | — |

Every verify is saved: the asset gets a *verified* entry in its history, with the auditor, handheld, time and location chosen.

## Step 5 · Finishing

### Audit: report, then confirm

1. **Finish audit** stops the reader and opens the audit report. It shows:
    - the % and "950 of 980 found", tags read, time taken, auditor and handheld;
    - one line per tab with what was decided (e.g. "Unknown tags · 10: 6 assigned to assets, 4 ignored");
    - tags assigned or changed during the audit;
    - anything still to decide, each linking back to its tab;
    - a note for the reviewer and the tick "I confirm this report is correct".
2. **Confirm and submit** works only when nothing is left to decide. The audit then goes to the web admin for review.
3. **Keep on hold** saves it. It shows under *Continue* on the Scan hub and on the Dashboard. Sign-out stays blocked until it is submitted.
4. **Back to scanning** reopens the scan screen with everything kept.

### Assign: summary

**Finish** shows a short summary and saves it for upload:

- tags assigned (with the asset list), tags changed (with reasons), assets still not tagged;
- any blocked attempts (e.g. a tag already on another asset).

The assign summary needs no review. The location's "not tagged" count updates at once.

## Rules and edge cases

| Situation | Rule |
| --- | --- |
| One asset, one active tag | Linking a new tag to a tagged asset always replaces the old one. A tag can belong to only one asset. |
| What counts as "expected" in an audit | Only **tagged** assets of the location count toward "X of Y found". Untagged assets can't be read, so they sit in **Not tagged** instead of inflating **Missing**. Each untagged asset still needs a decision (tag now, seen, not here) before submit, so a location can't show 100% while untagged assets are gone. Tagging an asset during the audit adds it to both counts: 950 of 980 becomes 951 of 981. |
| Parent location chosen | Every location inside it is included. Misplaced means "belongs outside the chosen location", not just outside one room. The handheld can't tell which room inside it an asset was read in, so a parent audit can't catch assets swapped between its rooms. A short note says so when a parent is chosen; room-level audits stay the default. |
| The same tag read again | Counted once. It never beeps twice in one scan. |
| Leaving the scan screen | The reader stops. The scan is kept and shows under *Continue* on the hub. |
| App closed or handheld restarted mid-scan | The scan reopens where it stopped, with every read and decision kept. |
| Offline | Everything works offline. Links, decisions and verifies are saved on the handheld and upload later. |
| Scanner not connected | Start, the ring and Verify are disabled, with "Connect the scanner" and a **Reconnect** button. Lists can still be read and acted on. |
| Two auditors on the same location at once | Allowed. Each has their own session; the web admin shows both. |
| Undo | A tag link can be undone in the same session from **Assigned now**. After finishing, changes go through Change tag. |
| Reads through walls | Continuous reading picks up tags in the next room. Misplaced assets and unknown tags count only above a signal threshold set per branch in the web admin; weaker ones are folded and need no decision. |
| Linking a tag during an audit | Opening a link sheet pauses the continuous reading and switches to short range. Closing it restores the audit's power and asks Resume, so the nearest-tag read is never mixed with the room scan. |
| Labels already stuck on nearby assets | When labels are stuck on many assets before linking, the nearest read can be the neighbour's label. A tag counts as nearest only when it is clearly stronger than the next; otherwise the auditor picks, and Locate beeps on the picked tag to confirm it. |
| Same tag or asset linked on two handhelds offline | The tag-in-use check only knows what this handheld has synced. On upload the first link wins; the second goes to Sync conflicts (SY-03) and the asset shows as not tagged until it is resolved. |
| Old tag read after a change | A replaced tag still stuck on the asset shows as "Old tag of AST-000431", never as unknown, and isn't counted. The Change tag step reminds the auditor to peel it off. |
| Location not on this handheld | Without its asset list the handheld can't sort reads into found, missing or misplaced. Such rows show a cloud icon; choosing one downloads it first. Offline, Start stays disabled with "Download needed". |
| Large audits | Every tab with decisions has an "all" action (Confirm all missing, Flag all to return, Ignore all unknown, Mark all not here), so a 1,000-asset audit doesn't need 100 single taps to submit. |
| Tagging task for a category | Tagging jobs from the web admin can be scoped by category. Opening one from My tasks chooses its location and filters Not tagged to that category; a chip clears the filter. |

## What changes from the current build

The new pages use the IDs **SV-01 to SV-08** (Scan v2), so they don't clash with the screens already built.

### Screens

| Current screen(s) | Becomes | Change |
| --- | --- | --- |
| SC-01 Scan hub | **SV-01** | Three choices: Audit, Assign tags, Verify asset; plus My tasks today and Continue |
| SC-02 Location | **SV-02** | Grouped list by parent with counts, search, QR scan only |
| SC-03 Audit scan, SC-03 Live, SC-03a to SC-03e sheets, SC-07 Unknown | **SV-03** | Small ring, six tabs, row sheets; unknown tags are a tab |
| SC-04 Assign scan, SC-04 Live, TA-01, TA-02, TA-03 | **SV-04** | One assign screen with four tabs |
| SC-05 Lookup, SC-06 Several tags | **SV-05** | Verify asset, no location |
| TA-04 Tag problem, TA-06 Replace tag | **SV-06** | The link sheets: asset first, tag first, change tag, blocked |
| SC-10 Audit report | **SV-07** | Same rules; adds tags assigned during the audit |
| TA-05 Tagging summary | **SV-08** | Assign summary |
| SC-08 Signal finder | Kept as it is | Opened from **Find it** on the Missing tab |
| SC-09 Write tag | Removed from the Scan hub | Tags are linked by their own code; nothing is written to them |

Task flows follow: A-01 → SV-02 with the task's location chosen; A-02 → SV-03; A-04 → SV-03 Misplaced sheet; A-06 → SV-07; TA-01 to TA-05 → SV-04 and SV-08.

### Data (DATABASE.md)

| Where | Change |
| --- | --- |
| `scan_sessions.location_chosen_by` | Values become `list`, `search`, `qr_scan` (was `location_tag_scan`). The QR is matched on `locations.location_tag_qr`. |
| `scan_sessions.expected_count` | Counts **tagged** assets only. Add `not_tagged_count`. |
| `audit_result` enum | Add `not_tagged`, for the report. |
| `audit_results.action_taken` | Add `tag_assigned` and `tag_changed`. |
| `asset_tags` | Add `replace_reason` (`damaged`, `lost`, `wrong_tag`, `other`) and `replace_note`. |
| `asset_event_type` enum | Add `verified`. A verify writes an `asset_history` row; it doesn't create a scan session. |
| `scan_purpose` enum | `lookup` and `write_tag` are no longer used by the Scan hub (`write_tag` is removed: tags are linked by their own code, not written). |
| `read_classification` | `location_tag` is no longer produced, because locations are chosen by QR. |
| Audit decisions and thresholds | audit_results.action_taken adds seen_no_tag and not_here (untagged assets). A per-branch misplaced and unknown signal threshold (dBm) is added to the device profile, compared against scan_reads.rssi_best. |
| Tagging methods | tag_bind_method uses batch_confirm for the sweep and guided_queue for One at a time, and adds code_then_tag. A sweep sets print_batch_items.state to applied and assets.tag_state from printed to tagged. Label printing in the web admin can be run per location, sorted by aisle, rack and shelf. |
| Tag label codes | asset_tags and print_batch_items keep the barcode and QR values printed on the tag label (both may be present), indexed for lookup. The tag's EPC can be encoded directly in them. tag_bind_method adds label_code_scan. |

The API, sync outbox and audit logic changes are in SCAN_V2_IMPLEMENTATION_PLAN.md.

## Design set

Eight pages, drawn as new rows on the handheld canvas with every state shown as its own board, so nothing is hidden behind a tap.

| ID | Page | Boards (states) |
| --- | --- | --- |
| SV-01 | Scan hub | Default with tasks and Continue; no tasks |
| SV-02 | Choose location | Browse (Audit counts); Browse (Assign counts); Search results; QR scan result and errors; parent chosen |
| SV-03 | Audit scan | Ready; Scanning (Found tab); Missing tab; Not tagged tab; Unknown tags tab; Misplaced and From lost sheets |
| SV-04 | Assign tags | How are the tags labelled?; Printed labels sweep; Barcode then tag; One at a time; Not tagged tab; New tags tab; Tagged tab; Assigned now with Undo |
| SV-05 | Verify asset | Ready; Verified; Belongs elsewhere; Tag not assigned; Several tags |
| SV-06 | Link tag sheets | Asset first (read nearest); Tag first (choose asset); Change tag with reason; Blocked: tag on another asset |
| SV-07 | Audit report | Items still to decide; Ready to confirm |
| SV-08 | Assign summary | Done |

37 boards. They keep the approved theme, the scanner status bar and the yellow Scan colour, and every button links to the board it opens. The implementation plan for Antigravity (SCAN_V2_IMPLEMENTATION_PLAN.md) replaces MOBILE_APP.md §5.5 (Scan rows), §9 and the M5 rows of §10.

## Decisions

All seven were accepted on 8 Dec 2026.

- [x] **Audit count covers tagged assets only.** "X of Y found" counts tagged assets. Untagged assets sit in the **Not tagged** tab and are shown separately in the report. Each one still needs a decision (tag now, seen with no tag, not here) before submit.
- [x] **Tag code as read.** Assigning links the tag's existing code (EPC) to the asset; nothing is written to the tag. If tags must carry a company code, the handheld would write it during the link step.
- [x] **Write tag tool (SC-09).** Proposed: remove it from the Scan hub. Keep it only if tags need writing (previous point).
- [x] **Find a missing asset.** Proposed: reached from **Find it** on the Missing tab, from Missing near me (F-01) and from the asset page. It isn't a fourth choice on the hub.
- [x] **A tag on another asset.** Proposed: blocked by default; **Move tag to this asset** is allowed after a second confirm, and the other asset becomes untagged.
- [x] **Verify location.** Proposed: **Confirm it's here** asks the auditor to confirm the home location or pick the real one, because the handheld doesn't know where it is. Scanning a location QR on the Verify screen sets the location for the next verifies, so a walk through one room needs no questions.
- [x] **Trigger on the hub.** Proposed: pulling the trigger on the Scan hub starts Verify an asset.
