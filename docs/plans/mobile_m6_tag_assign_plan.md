# Mobile app: M6 Tag assign (bulk), implementation plan

Screens: TA-01 What to tag, TA-02 How to tag, SC-04 Assign tags (ready and live, also opened as TA-03), TA-04 Tag problem, TA-05 Tagging summary. TA-06 Replace tag is already built (M6 inventory actions) and is only linked from here.
Designs: `docs/mobile/screenshots/TA01-TagScope.png`, `TA02-TagMethod.png`, `SC04-AssignScan.png`, `SC04-AssignScan-Live.png`, `TA04-TagProblem.png`, `TA05-TagSummary.png` (and the `.dc.html` sources).

## 0. What this plan covers, and what it does not

Covered: choosing what to tag (from a tagging task, or freely by location, category, sub-category or print batch), choosing how, the tagging loop with its four lists, every problem and its fix, the summary, sending everything to the server offline-first, the web side the phone depends on, and the tests.

Not covered, by earlier decision: **writing tags.** Tags are factory-encoded or printed with their EPC already written by the label printer; the handheld only reads a tag and binds it to an asset. So the design's method "Encode a blank tag" and the switch "Lock each tag after writing" are not built (locking is a write). Where the design says "Hold one blank tag", the phone says "Hold one new tag".

### What exists today (read from the code and the database)

| Part | State |
| --- | --- |
| `POST /api/handheld/tags/bind` | Works: binds an EPC to an asset, marks a printed label applied, history `tag_bound`, activity, sighting. A retry of the same bind is a success. A tag already on another asset answers `409` **without saying which asset** (TA-04 needs it). |
| `GET /api/handheld/tagging-jobs` | Lists jobs, but only the assets of jobs made **from a print batch**. Jobs made on the web without labels (`POST /api/tags/tagging-jobs`) have no asset list on the phone. |
| `POST /api/handheld/tagging-jobs/:id/problem` | Only adds 1 to a counter. It does not say **which asset** or **why**, so TA-05 cannot list "Skipped · not on the shelf". A retry counts twice. |
| Job progress | `done_count` is only worked out for print-batch jobs. A job made without labels stays at 0 done forever. |
| Job branch | Jobs made without labels have no place, so `sync/tasks` sends them to **every branch** (the query lets `location_id IS NULL` through). |
| Assigning a job | The web cannot give a job to a person or a handheld; all 6 open jobs are unassigned. |
| Data | 15,757 assets have a printed label waiting to be bound, 12 have none, 27,364 printed labels carry a planned EPC. So "bind a pre-printed label" is the main real flow. |
| Phone | `tagging_jobs` rows come with the tasks stream; T-01 and T-02 list them and "Start tagging" opens the TA-01 placeholder. Local `asset_tags` and `assets` (with `tag_state`, `barcode_value`) exist for downloaded places. |

## 1. Business rules (the phone, the server and the web must agree)

### 1.1 What "needs a tag" means
An active asset, not disposed, whose `tag_state` is `not_tagged` or `printed` (label printed, not yet confirmed on the asset). `tagged`, `verified` and `voided` do not need one. The count shown is always worked out by the server for the branch ("120 assets need a tag · 980 assets in total") and kept on the handheld for offline use.

### 1.2 Where a tagging run comes from
- **From a task** (T-01 / T-02 "Start tagging"): the job's own list of assets. TA-01 is skipped; the header says "Task · Tag 120 assets · due tomorrow".
- **Free** (Scan tab "Assign tags", D-01 quick action "Tag assign", I-03 "Tag the untagged"): the person picks a scope in TA-01. On Start the handheld **creates a job on the server for itself** ("TJ-0068 · IT Store"), so the web sees who is tagging what, progress is counted the same way, and a second person cannot unknowingly tag the same list. Offline, the job is made locally and sent first when online.
- A job's asset list is **frozen when the job is made** (at most 5,000 assets; larger scopes are refused with "Choose a smaller place or a category"). Assets that get a tag some other way while the job runs count as done, not as missing.

### 1.3 The three ways to tag (TA-02)

| Method | Each pull of the trigger | Bind method sent | When it is offered |
| --- | --- | --- | --- |
| **Bind a pre-printed label** | Reads the label's RFID tag. The EPC must be the one printed for an asset in this run (`epc_planned`); that asset is bound. If the imager is used first (barcode), the tag must match that label. | `batch_confirm` with the label (`printBatchItemId`) | When the scope has printed labels; shows "Fits PB-2041" (the batch code) |
| **Read a new tag for each asset** (the design's guided loop) | Binds the one tag in front of the reader to the **current** asset in the list, then moves to the next. | `guided_queue` | Always |
| **Scan the asset QR, then the tag** | First reads the asset's QR or barcode with the imager (picks the asset, in any order), then reads the tag. | `scan_to_bind` | Always; needs a scanner with an imager |

### 1.4 What a read can turn into (checked in this order, on the handheld, before anything is sent)
1. **No tag** read within 2 seconds → "No tag answered. Hold the tag closer." (nothing recorded).
2. **Several tags**: the strongest is not at least 6 dB stronger than the next → "More than one tag is near the reader. Hold only one." (nothing recorded).
3. **Weak read**: the only tag is weaker than the company's weak-read limit (default −70 dBm) → TA-04 *Weak read*, with "Read again" (recommended) or "Use it anyway".
4. **Already used**: the EPC is active on another asset (checked in the local tags, in this run, and by the server when online) → TA-04 *Already used*.
5. **Label belongs to another asset** (pre-printed method): the EPC is a planned EPC of a different asset → TA-04 *Label for another asset*, with "Tag that asset instead" or "Read another tag".
6. **Wrong tag type**: the asset's category (or sub-category) has a default tag type, and the read EPC is in another tag type's EPC range (only when the company set ranges, question 4) → TA-04 *Wrong tag type*. Without ranges the person can still report it from the asset card.
7. Otherwise **Assigned**: saved on the handheld at once (the run moves on), sent by the outbox. Sound: the "bound" vibration (Android); no beep tones (as in the finder).

Pausing stops the reader. The trigger only works while SC-04 is in front. Double pulls of the same tag on the same asset are ignored.

### 1.5 Problems and their fixes (TA-04)

| Problem | What the screen shows | Choices (first is the default) |
| --- | --- | --- |
| Already used | Tag read, belongs to (code · name, in red), that asset is in (place), this asset | **Use a new tag** (read another) · **Move this tag to {this asset}** (takes it off the other one; needs permission `tag.bind_handheld` and the other asset in the person's scope; the other asset becomes "needs a tag") · **Skip this asset** |
| Wrong tag type | Tag read, needed type (from the category), this asset | **Read a {needed type} tag** · **Use it anyway** (recorded as a problem with the note) · **Skip this asset** |
| Weak read | Signal, limit, this asset | **Read again** · **Use it anyway** · **Skip this asset** |
| Label for another asset | Tag read, printed for (code · name), this asset | **Tag {that asset} instead** (makes it current) · **Read another tag** · **Skip this asset** |

Skip asks for a reason chip: Not found here · Cannot reach · Needs a different tag · Damaged · Other (text, up to 200 characters). Every problem and skip is kept per asset with its reason and shows in the Skipped and Problems lists and in TA-05.

### 1.6 Finishing
- **Finish** opens TA-05. The run can be finished with assets still to tag; they stay in the job.
- The job becomes `completed` on the server when every asset in it is tagged (bound here, elsewhere, or by another person). Otherwise it stays `in_progress` with its skipped and problem counts, so it stays in T-01 under Today / Overdue.
- **Tag now** in TA-05 reopens SC-04 with that asset as current.
- **Undo** (on an Assigned row) is possible while the bind is still waiting to be sent. After it is sent, the row says "Use Replace tag to change it" (TA-06).
- A run on this handheld survives closing the app (saved after every read) and is continued from T-01, T-02 or D-01. Signing out is blocked while binds are waiting to be sent (as for audits).

## 2. Server work

1. **Migration 0059 `tagging_runs`.**
   - `tagging_jobs`: add `branch_id` (filled from the batch or the location; old jobs backfilled from their filter's branch), `scope_kind` (`location`, `category`, `sub_category`, `print_batch`, `selection`), `scope_label`, `client_job_id` (unique per company, for safe retries), `finished_at`.
   - New `tagging_job_assets` (job, asset, sequence, `state` = `pending` / `done` / `skipped` / `problem`, `reason`, `note`, `problem_kind`, `epc`, `print_batch_item_id`, `done_at`, `done_by`, `device_id`, `client_op_id` unique): one row per asset, frozen at creation, with row security like the other tables. Backfilled for the 6 open jobs (from their batch items, or their filter).
   - `tag_types.epc_prefixes text[]` (optional; only used if the company fills it, question 4).
   - Setting `security.handheld.weak_read_dbm` (default −70), shown in web Settings → Handheld.
2. **Scope routes for TA-01.** `GET /api/handheld/tagging/scopes?kind=location|category|sub_category|print_batch` returns the branch's choices with how many need a tag and how many assets in total (places by path, batches by code with "printed, not yet applied"). `GET /api/handheld/tagging/count?kind&id` for the big number.
3. **`POST /api/handheld/tagging-jobs`** `{ clientJobId, scope: { kind, id }, method }`: makes the job for this person and handheld, freezes the list, answers the job with its assets. The same `clientJobId` again returns the same job.
4. **`GET /api/handheld/tagging-jobs/:id/assets`**: the full list for the loop (asset id, code, name, place path, barcode, category default tag type, planned EPC and label id if printed, state, reason). The existing `GET tagging-jobs` keeps working and gains `scopeLabel`, `branch`, counts.
5. **Bind** gains `jobId` and `clientOpId`; marks the job asset `done`; recounts the job for every kind of job; finishes it when nothing is pending. A `409` for a tag in use now carries `holder: { assetId, code, name, place }`.
6. **`POST /api/handheld/tagging-jobs/:id/assets/:assetId/skip`** and **`/problem`** `{ kind, reason, note, clientOpId }` replace the counter-only route (kept as a thin wrapper so old calls still work, without double counting); **`/reset`** for "Tag now" (back to pending).
7. **`POST /api/handheld/tags/move`** `{ epc, toAssetId, reason, clientOpId }`: ends the tag on the old asset (`replaced` with reason "moved to AST-…"; old asset back to "needs a tag"), binds it to the new one, history on both, activity log.
8. **`GET /api/handheld/tags/lookup?epc=`**: who holds an EPC (for the online check before showing Assigned).
9. **`POST /api/handheld/tagging-jobs/:id/finish`** `{ summary }`: records the end of the run (`finished_at`, counts) and returns the job's state.
10. **Fixes:** `sync/tasks` uses the job's `branch_id` (no more jobs in every branch) and sends `scope_label`, `method`, `batch_code`, `pending_count`; the problem counter no longer counts a retry twice.
11. **Web (Tags → Tagging jobs):** Assign to a person or a handheld, change the due date, cancel; a job page with progress, the per-asset list with skipped and problem reasons, and who tagged what. Small, needed so jobs can reach a phone.

Server tests (real API, one file at a time): job made from each scope kind with the right list and counts; same `clientJobId` twice gives one job; scope over 5,000 refused; bind with job marks done and recounts, finishes the job; `409` names the holder; skip, problem and reset per asset, retried twice = counted once; move tag (both assets' states and history); lookup; a branch never sees another branch's jobs; a job made on the web without labels now has assets and progress; the old problem route still works.

## 3. Phone data layer (`src/tagging/`)

- **Schema (phone, migration index 5):** `tag_runs` (id, job id, client job id, scope, method, status `ready` / `tagging` / `paused` / `finished`, started, finished, counts) and `tag_run_items` (run, asset, sequence, code, name, place, barcode, planned EPC, label id, needed tag type, `state`, EPC, reason, note, time, `sent`). Saved after every read.
- **Outbox kinds** (ordered per run): `tag_job_create`, `tag_bind`, `tag_skip`, `tag_problem`, `tag_reset`, `tag_move`, `tag_finish`. A bind made offline for a job not yet created carries the client job id; the server resolves it. On a final refusal the item goes to Problems with the server's reason, never silently lost.
- **`run.ts` (pure, fully unit tested):** queue order (print-batch sequence, otherwise by place path then asset code), current asset, the read rules of 1.4 in order, assign / skip / problem / move / reset / undo, counts, percent, still-to-tag; works on 5,000 items without slowing the screen (no full list rebuild per read).
- **`scope.ts`:** TA-01 choices from the server, kept for offline use; a scope chosen offline uses the last saved list and says "as of {time}".
- **`useTagRun.ts`:** owns the reader on SC-04 (claim, trigger, release on leaving), feeds reads to the engine, gives back the screen state.
- **Local apply:** a bind updates the local asset (`tag_state` tagged, `current_epc`) and adds a local active tag at once, so I-08, search and audits see it; restored if the server refuses.
- **Dev preview (simulator only, like the audit example):** a "Preview tagging" run that feeds made-up reads (good, weak, several, already used, wrong label) so the whole loop can be walked without a scanner. Hidden in release builds.

## 4. Screens

### 4.1 TA-01 What to tag (`TA01-TagScope`)
Header "Assign tags", sub-line from the task or "Choose what to tag". Step bar **1 What to tag — 2 How — 3 Tag**. "CHOOSE THE ASSETS" radio cards: By location, By category, By sub-category, By print batch (each with its hint; print batch hidden when the branch has none open). Chips of the choices for the selected kind (places as "Floor 3 · IT Store", most needing a tag first, "More…" opens a searchable list). Purple count card: "**120** assets need a tag · in this location · 980 assets in total". A choice with 0 shows "Nothing to tag here" and Next stays off. Footer **Next: choose how**. From a task: skipped.

### 4.2 TA-02 How to tag (`TA02-TagMethod`)
Step 2 bar, summary line "**120 assets** · Floor 3 · IT Store". Method cards as in 1.3 with their step pill and hint; "Fits PB-2041" when labels are printed; the default is the pre-printed label when it fits, otherwise "Read a new tag for each asset". Footer **Start tagging** (scanner alert first on iOS). The design's third card "Encode a blank tag" and the lock switch are not shown (section 0).

### 4.3 SC-04 Assign tags (ready `SC04-AssignScan`, live `SC04-AssignScan-Live`)
Title "Assign tags · {place}", sub "{department} · {n} assets need a tag". **Current asset card** ("FIRST ASSET TO TAG" / "NOW · HOLD ONE NEW TAG ON THE READER", name · code, **Skip**); in QR method it reads "NOW · SCAN THE ASSET QR". **Ring**: yellow Start ("Tap or pull trigger"), then purple progress with "Assigning… 38% · 46 / 120 assigned"; tap pauses. Hint line per method. **Four tabs with counts**: Assigned, Still to tag, Skipped, Problems; lists newest first ("Dell P2423 monitor · AST-000564 · EPC …564 · just now", **View ›** opens I-08; a problem row opens TA-04; a still-to-tag row "Tag this one" makes it current). Footer **Pause / Resume** and **Finish**. A message strip for "No tag answered" and "More than one tag", gone on the next good read. Back while tagging asks "Leave tagging? Your progress is kept."

### 4.4 TA-04 Tag problem (`TA04-TagProblem`)
Title "Tag problem", sub "AST-000528 · Dell P2423 monitor". Chips of the four kinds (the current one red; the others switch the explanation, so the person can re-classify). Red card with the title and one line. Facts table as in 1.5. "WHAT DO YOU WANT TO DO?" radios. Footer button named after the choice ("Read another tag", "Move tag", "Skip asset"). Opened from a read (live) or from a Problems row (later).

### 4.5 TA-05 Tagging summary (`TA05-TagSummary`)
Title "Tagging summary", sub "Assign tags · {place}". Ring with %, "117 of 120 tagged", "{place} · {time} · {batch}" and "{method}". Three tiles: bound, skipped, problems (with "solved" when all were fixed). "STILL TO TAG · n" rows with the reason and **Tag now**. Sync card "117 bindings waiting to sync · Saved on this handheld · sends when online" with **Sync now** (or "All sent ✓", or the error and **Try again**). Footer **Done · back to Tasks**.

### 4.6 Wiring
- T-02 tagging task: **Start tagging** / **Continue tagging** opens TA-02 (or SC-04 if a run exists); its facts gain method, batch, skipped and problems.
- T-01 tagging rows: progress from the local run while it is newer (as audits).
- Scan tab purpose "Assign tags" and D-01 "Tag assign" open TA-01; I-03 gains "Tag the untagged (n)" when the place has some.
- D-01 "Active task" card shows a running tagging run with **Continue**.
- Sign-out guard counts unsent binds.

## 5. Offline and sync
Choosing a scope needs the last saved choices (made at every sync); creating a job, binding, skipping and problems all work offline and go out through the outbox in order. Only "Move this tag" and the server check of a tag held by an asset that is not on the handheld need a connection; offline the screen says so and offers the other choices. Sync after the run refreshes the job and T-01.

## 6. Build order (each step reported with test counts before the next)
1. Server: migration 0059, scope routes, job create and assets, bind/skip/problem/reset/move/lookup/finish, fixes, tests.
2. Web: assign, due date, job page with per-asset list.
3. Phone: schema 5, `run.ts` with tests, outbox kinds with tests, local apply.
4. SC-04 ready and live with the dev preview (started from a task, so it can be tested before TA-01 exists).
5. TA-04, TA-05.
6. TA-01, TA-02, wiring.
7. Hardening, design comparison with a written deviation list, docs (`HANDHELD-API.md`, build log).

## 7. Testing
- **Server:** section 2 list, plus the whole API suite (`npm test`).
- **Phone engine (vitest):** each read rule of 1.4 at its boundary (exactly 6 dB apart, exactly −70 dBm), the order of the rules, every TA-04 choice, skip with each reason, reset, undo before and after sending, move, resume after a restart in the middle of a run, offline then online with a job made offline, a refused bind going to Problems, counts always equal to the list lengths, 5,000-item run under 50 ms per read, percent never 100 until everything is bound.
- **Number agreement:** TA-01 count = server count = web job target; TA-05 counts = server job counts after sync.
- **Simulator walk-through (you tap, I read):** TA-01 each kind, TA-02 each method, SC-04 with the dev preview through every problem, TA-05 with unsent binds, airplane mode, start from a task and from free scope.
- **On a Chainway handheld (when the native module is built):** 50 assets by each method; marked "built, not device-tested" until then.

## 8. Hardening checklist
No hooks after early returns; stable list keys; the reader released on every exit path (back, finish, app in background, sign-out); a double pull binds once; a read arriving after Pause is ignored; no state update after leaving; error boundary on every screen; numbers never typed in the app; long names wrap to two lines; large text and high contrast checked.

## 9. Known gaps declared now
- No tag writing, no encode, no locking (decision). TA-04 has "Label for another asset" in place of the design's "Write failed".
- "Wrong tag type" is detected only if the company enters EPC ranges per tag type (question 4); otherwise it is reported by the person.
- Beep tones are not played (vibration only), as in the finder.
- Everything that reads tags or barcodes needs a scanner; iOS shows the "No scanner integrated" alert, and the dev preview is for the simulator only.

## 10. Effort
Server 3/10, web 1/10, phone data and tests 2/10, TA-01 and TA-02 1/10, SC-04 2/10, TA-04 and TA-05 1/10. Order of value: server and SC-04 (nothing works without them), then TA-04, TA-05, TA-01, TA-02.

## 11. Definition of done
Every row of section 4 works against the real server data; a job made on the web, one made from a print batch and one made on the phone can each be tagged end to end (in the dev preview) and match on the web; counts agree on TA-01, SC-04, TA-05, T-01, T-02 and the web; all new tests pass together with the existing mobile (185) and API (202) suites; the simulator walk-through has no crash and no wrong number; the deviation list is written; nothing is committed without your word.

## 12. Questions (my recommendation first)
1. **Free tagging makes a job.** Recommended: starting from TA-01 creates a job for this person on the server, so the web sees it and counts stay in one place. Alternative: free runs stay on the handheld and only the binds are sent (simpler, invisible to the web until done).
2. **Pre-printed labels.** Recommended: one pull reads the label's tag and the planned EPC tells which asset it is; the barcode step is optional (used only to pick the asset when the tag does not answer). Alternative: as designed, always barcode first, then the tag (two actions per asset).
3. **"Move this tag" in TA-04.** Recommended: allowed with `tag.bind_handheld` when the other asset is in the person's scope, online only, recorded on both assets. Alternative: never move; the person must use a new tag and report the other asset.
4. **Wrong tag type.** Recommended: optional EPC ranges per tag type on the web (empty = no automatic check; the person can still report it). Alternative: only reported by the person.
5. **Weak-read limit.** Recommended: a company setting, default −70 dBm, with "Use it anyway". Alternative: a fixed −70 dBm in the app.
6. **Web assign.** Recommended: add Assign (person or handheld) and due date to tagging jobs on the web now. Alternative: phone-made jobs only; web jobs stay unassigned and visible to everyone in the branch.
7. **Job size limit.** Recommended: 5,000 assets per job. Alternative: 2,000 (lighter phones), or no limit.
8. **Order.** Recommended: server, web, phone data, SC-04 with the preview, TA-04, TA-05, TA-01, TA-02.
