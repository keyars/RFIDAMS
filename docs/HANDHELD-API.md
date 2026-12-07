# Handheld API

What the Android app on a Chainway handheld must do to work with RFIDAMS. All paths start with `/api/handheld/`. Bodies are JSON; errors come back as `{ "error": "message to show" }`.

A working reference client is [apps/api/src/sim-handheld.ts](../apps/api/src/sim-handheld.ts); the signing code is [apps/api/src/handheld/protocol.ts](../apps/api/src/handheld/protocol.ts).

## 1. Keys and signing

On first start the app creates a key pair in the Android Keystore: **EC P-256** (preferred) or RSA 2048+. The private key never leaves the handheld. The public key is sent once, as an SPKI PEM, when enrolling.

**Every** request, including enrolment, carries:

| Header | Value |
| --- | --- |
| `x-device-id` | Device ID from enrolment (not on the enrol call) |
| `x-device-time` | Unix time in milliseconds |
| `x-device-nonce` | New random value each time, 16–64 characters `A-Z a-z 0-9 _ -` |
| `x-device-signature` | Base64 SHA-256 signature (ECDSA in DER form, or RSA PKCS#1 v1.5) of the signing string |

The signing string is these five lines joined with `\n`:

```
METHOD                      e.g. POST
PATH AND QUERY              e.g. /api/handheld/audit-tasks?branch=1
x-device-time
x-device-nonce
hex SHA-256 of the exact body bytes sent (of the empty string if there is no body)
```

- The clock may differ from the server by at most 5 minutes.
- A nonce is accepted once. A retry needs a new time, nonce and signature.
- A body may be at most 12 MB.

## 2. Enrolment

The web shows a QR holding `{"app":"rfidams","server":"https://…","code":"ABC-123"}`. The user scans it, or types the server address and code. A code works once, for 15 minutes.

`POST enrol`

```json
{ "code": "ABC-123", "publicKey": "-----BEGIN PUBLIC KEY-----…", "serialNumber": "C72A2304118", "model": "C72",
  "appVersion": "2.4.1", "appVersionCode": 20401, "osVersion": "Android 11", "readerFirmware": "UHF-R2000-4.2" }
```

`osVersion` and `readerFirmware` are optional. Reply `201`: `{ "deviceId", "name", "status": "pending_approval" }`. Keep `deviceId`. After 10 failed attempts from one address the server answers `429` for 15 minutes.

`GET enrol/status` → `{ "name", "branch", "status" }`. Poll until `active`. `wiped` means the request was rejected: delete the key and start again.

## 3. Sign-in

`POST sign-in` `{ "loginId", "pin" }` → `{ "token", "expiresInSeconds", "user": { "name", "role", "permissions" }, "pinMustChange", "settings" }`

- Scanning calls send `authorization: Handheld <token>` in addition to the signature. The token lasts 12 hours and only on this handheld.
- One person is signed in at a time; a new sign-in ends the previous one.
- Wrong PINs are counted for the person across all handhelds. The limit and the wait come from company settings (5 and 15 minutes by default). Past the limit sign-in answers `429` until the wait ends or an administrator unlocks the person. An administrator lock answers `423`.
- `pinMustChange: true` means an administrator set the PIN. Every route except `POST pin/change` and `POST sign-out` answers `403` with `code: "PIN_CHANGE_REQUIRED"` until the PIN is changed.
- The user sees only the branches both they and the handheld are allowed.

`POST pin/change` `{ "currentPin", "newPin" }` needs the sign-in token. The new PIN follows the company PIN rules (length, no runs or repeats) and must differ from the old one. Wrong current PIN is `401`.

`POST sign-out` ends the session.

## 4. Status report

`POST heartbeat`, about every minute while the app is open and after each upload. No sign-in needed.

| Field | Notes |
| --- | --- |
| `pendingUploads` | Required. Scans waiting to upload. Above 0 shows as "Syncing" |
| `batteryPct`, `charging` | |
| `appVersion`, `appVersionCode`, `osVersion`, `readerFirmware` | |
| `readerConnected`, `readerTempC`, `network` | `network`: `wifi`, `mobile`, `offline` |
| `storageUsedBytes`, `storageTotalBytes` | |
| `settingsVersion` | The settings version the app is running |
| `synced` | `true` when this report follows a completed upload |

Reply for an active handheld:

```json
{ "status": "active", "wipe": false,
  "settings": { "version": 3, "rfidPowerDbm": 20, "gen2Session": "S1", "scanMode": "rfid",
                "autoLockMinutes": 5, "allowedBranchIds": [], "offlineLimitHours": 72 },
  "update": { "releaseId", "versionName", "versionCode", "sha256", "sizeBytes", "installTiming", "whatsNew" },
  "minVersionName": "2.3.0", "mustUpdate": false }
```

- `update` is `null` when there is nothing to install.
- `allowedBranchIds: []` means no limit.
- When not active: `{ "status": "disabled" | "pending_approval", "reason", "wipe" }`, or `{ "status": "wiped" }`.

A handheld is shown offline 15 minutes after its last report.

**App's duty:** apply `settings`, send back `settingsVersion`, ask for the PIN after `autoLockMinutes`, and stop new work after `offlineLimitHours` without contact. The server cannot enforce the last two.

## 5. Wipe

When a reply has `"wipe": true`: erase the app database and cached files, call `POST wipe/confirm`, then delete the key pair.

## 6. App updates

`GET releases/:id/download` returns the APK, with the expected hash in `x-content-sha256`. Before installing, check that the SHA-256 of the file matches and that it is signed with the same certificate as the installed app. Follow `installTiming`: `when_idle` (no audit running) or `next_sign_in`.

Then `POST releases/:id/result` `{ "ok": true }` or `{ "ok": false, "reason": "…" }`.

## 7. Scanning routes

These need the signature and the sign-in token.

| Area | Routes |
| --- | --- |
| Tags | `GET tagging-jobs`, `POST tags/bind`, `POST tags/replace`, `POST tagging-jobs/:id/problem` |
| Audits | `GET audit-tasks`, `GET audit-tasks/:id/expected`, `POST audit-sessions`, then `…/:id/reads`, `finish`, `resolve`, `confirm`, `abandon` |
| Missing | `GET watchlist`, `POST sightings` |
| Operations | `GET`/`POST transfers`, `POST transfers/:id/dispatch`, `receive`, `GET`/`POST checkouts`, `POST checkins`, `POST moves` |
| Notifications | `GET notifications`, `POST notifications/ack` (see 7.1) |

### 7.1 Notifications

The handheld fetches; nothing is pushed. Call `GET /api/handheld/notifications` when signing in and on every sync. It returns up to 50 notifications for the signed-in person that this handheld has not yet confirmed: `{ items: [{ id, eventKey, title, body, link, at }] }`. Fetching alone does not consume them, so a lost response is safe. Show them, then call `POST /api/handheld/notifications/ack` with `{ ids: [...], read?: true }`; they are not returned again. Only events marked as suitable for handhelds are sent here (missing assets, watched assets, audits sent back or overdue, transfers sent or received, overdue check-outs), and only if the company switched Handheld on for the event in Settings and the person has not turned it off. Items older than 30 days are dropped.

Request bodies are defined by the schemas at the top of each `apps/api/src/routes/handheld-*.ts` file.

### 7.2 Download streams (sync) and dashboard numbers

All need the signature and sign-in. Every route takes `?branch=<id>` (the branch the person chose in S-06; default is the handheld's own branch; a branch the person may not use answers `403`). Row security applies.

**Cursor streams** (`GET sync/{stream}?cursor=&limit=`): `categories`, `sub-categories`, `lookup-values`, `tag-types`, `employees`, `locations`, `assets`, `asset-tags`, `missing`.

```json
{ "rows": [ { "id": "…", "…": "…", "removed": false } ], "nextCursor": "opaque", "hasMore": false, "pageSize": 500, "serverTime": "2026-12-06T16:50:00.000Z" }
```

- Order is `(updated_at, id)`. Send `nextCursor` back as `cursor`. When `hasMore` is true ask again at once. Save the cursor in the same transaction as the rows.
- The server decides `pageSize`; `limit` can only ask for fewer. A damaged cursor answers `400`: start the stream again.
- `removed: true` means delete the row on the handheld (retired, disposed, left the person's scope).
- `assets` and `asset-tags` only cover the locations of the person's open audit tasks plus locations added with `POST sync/packages` `{ "locationId", "action": "add" | "remove" }`. The first page of `assets` records the download in `offline_packages`.
- `missing` holds open cases and cases recovered in the last 90 days; `book_value` is `null` without `asset.view_financial`.

**Replace streams** (the whole current set each time; delete anything not in it): `sync/tasks` (`auditTasks`, `taggingJobs`, `transfers`, `checkouts`), `sync/watchlists` (`watchlists`, `hits` of the last 7 days), `sync/notifications` (latest 100 for the handheld channel, plus `unread`). Each carries `replace: true` and `serverTime`.

**`GET sync/settings`**: `device` (the remote settings), `company` (name, currency, timeZone, dateFormat, fiscalYearStartMonth), `rules` (pinLength, offlineLimitHours, badgeSignIn, audit rules, `missingAgeBandsDays`, `syncIntervalMinutes`), `branch`, `today` (the branch's date), `canSeeMoney`, `permissions`. Use `serverTime` to keep a clock offset; never trust the phone's clock for "today" or "overdue".

**Dashboard** (`GET dashboard/summary?period=today|week|month`, `coverage`, `missing`, `performance?days=7|30`): numbers for the branch worked out in its time zone. The reply states `from`, `to` and `timeZone`, so the app shows what the server counted. Weeks start on Monday. Money fields are `null` without `asset.view_financial`. `GET`/`PUT dashboard/layout` keeps the handheld layout (`[{ key, visible, order }]`) per person, separate from the web layout.

### 7.3 Inventory (M4)

All need the `asset.read` permission, a signed request and the handheld token. `?branch=` chooses the branch as everywhere else. In every query string, encode `'`, `(`, `)`, `!` and `*` too (`%27` and so on): the signature covers the address exactly as sent.

| Route | What it gives |
| --- | --- |
| `GET sync/assets` | Now also tag state, sub-category, condition, last seen (time and place), description, PO and invoice numbers, purchase, in-service, warranty, AMC and insurance dates, make, model, vendor, cost centre, custom fields. `cost`, `book_value`, `currency` only with `asset.view_financial` |
| `GET sync/asset-tags` | Now also `tag_type_id`, `bound_at`, `method`, `ended_at` |
| `POST sync/packages` `{locationId, action: add or remove}` | Keeps a place **and every place inside it that holds assets** on this handheld (manual packages only; task packages are never removed by hand). Answers `{changed, locationIds}` |
| `GET sync/settings` | Now also `issueTypes`, `maxIssuePhotos`, `maxIssueNote` |
| `GET inventory/locations` | Every location of the branch with `assets` and `tagged` counts for the whole subtree, last audit, next due, `downloaded`, `kept_by_task` |
| `GET inventory/locations/:id/audits` | The last 10 audits at a place |
| `GET inventory/categories` | Categories and sub-categories with branch-wide counts and tagged counts |
| `GET assets/search?q=&limit=` | Code, name, serial, barcode, QR, tag (also earlier tags), custodian. Ranked: exact, prefix, contains. `%` and `_` are plain characters. Max 100 |
| `GET assets/:id/detail` | The asset row (same fields as the download) plus history (latest 50, `before=` to page), last 10 audits, tags, photos, documents, custody history |
| `GET assets/:id/files/:fileId` | The file bytes, only for a photo or document of that asset whose virus check says clean |
| `GET issue-types` | `{types: [{code, label}], maxPhotos, maxNote}` |
| `POST files` `{name, dataBase64}` | One photo (JPEG or PNG, max 8 MB). Sending the same bytes twice returns the same id (200 instead of 201) |
| `POST asset-issues` `{clientRef, assetId, type, note?, photoFileIds[0..3]}` | Creates the issue and an `issue_reported` history event. The same `clientRef` twice returns the first one (`duplicate: true`). `note` is required for type `other` |

## 8. Status codes to handle

| Code | Meaning | App should |
| --- | --- | --- |
| 401 | Bad signature or clock, request repeated, or not signed in | Show the message; sign in again if asked |
| 403 | Handheld not active, or no access to its branches | Send a heartbeat to learn why |
| 409 | The action no longer fits the record's state | Show the message and refresh |
| 426 | App older than the minimum allowed version | Update before anyone can sign in or scan |
| 429 | Too many attempts | Wait |

## Server setting

`HANDHELD_SERVER_URL` is the address put into the enrolment QR. It defaults to `WEB_ORIGIN`. Set it to an HTTPS address the handhelds can reach.


## Moves, check-outs and check-ins by asset id (added with the mobile Inventory actions)

`POST /api/handheld/moves`, `POST /api/handheld/checkouts` and `POST /api/handheld/checkins` accept `assetIds` (uuid array) as well as `epcs`, so an asset with only a barcode can be moved, checked out or checked in. At least one of the two lists must be non-empty. `POST /checkins` also accepts `damagedAssetIds`. Unknown ids are reported like unknown tags (`unknown` on moves, 409 on check-outs).

`GET /api/handheld/sync/settings` now includes `rules.defaultCheckoutDays` (the company's usual check-out length).

## Tasks and audits for the Tasks tab (added with the mobile M6 Tasks and audit)

Migration `0058_task_code_note_files.sql` adds `audit_tasks.task_code` (`AT-0001`…, unique per company, filled for old tasks, set by a trigger for new ones), `audit_tasks.assigner_note` (up to 1,000 characters) and the link table `audit_task_files` (task, file, caption; row security per company).

**`GET sync/tasks`**, per audit task, now also returns: `task_code`, `assigner_note`, `assigned_by_name`, `assigned_by_role`, `assigned_user_name`, `assigned_team`, `assigned_to_this_device`, `assigned_to_me`, `category_names` (empty = all), `reviewer_name`, `session_updated_at`, `session_is_mine`, `session_on_other_device`, `files: [{ id, fileId, name, mime, size, caption }]` and `activity: [{ at, what, who, note? }]` (assigned, started, submitted, approved or rejected with the reviewer's comment; newest first, at most 10). Check-outs also carry `employee_name`, `employee_code` and `location_id`. The reply has a new `missingSummary: { total, places: [{ locationId, name, path, count, oldest, fromWatchlist }] }` (open and watching missing cases of the branch) for the "Find missing" task.

**`GET audit-sessions?mine=1&days=90`**: the audit sessions the signed-in person started on any handheld in the last `days` (1–365, default 90): `{ sessions: [{ id, code, status, taskId, taskCode, taskStatus, locationId, locationName, locationPath, startedAt, finishedAt, submittedAt, reviewedAt, expected, found, missing, foundPct, comment, reviewer, onThisDevice, deviceName, canReAudit }] }`. `found` includes assets found from lost. `canReAudit` is true when the session was rejected and its task waits for a re-audit. Anything other than `mine=1` answers `400`.

**`GET audit-tasks/:id/files/:fileId`**: the file attached to a task the handheld can see (same assignment rule as `sync/tasks`). Files found infected are refused.

**Barcode reads in an audit**: each item of `POST audit-sessions/:id/reads` may carry `barcode` (1–120 characters). It is sent when the asset's tag did not answer and the counter read its barcode or QR label instead (A-03); the read counts as a read of the asset's tag and the code is stored in `scan_reads.barcode_value`.

Web: `GET /api/audits/tasks/:id` returns `taskCode`, `note` and `files`; `PATCH` takes `note` (null clears it); `POST /api/audits/tasks/:id/files { fileId, caption? }` (at most 10, not on approved or cancelled tasks), `DELETE` and `GET /api/audits/tasks/:id/files/:fileId`. Uploading through `/api/files` is also allowed with `audit.plan`.

## 13. M6 Tag assign (bulk)

Migration `0059_tagging_runs.sql` freezes each tagging job's asset list in `app.tagging_job_assets` (with per-asset `state`, `problem_kind`, `reason`, `note`, `epc`, `done_at`, `done_by`, `device_id`), adds `app.tagging_ops` for idempotency (`clientOpId`), `app.tag_types.epc_prefixes`, and `security.handheld.weak_read_dbm` (default `-70`, delivered in `settingsFor`).

- `GET /api/handheld/tagging/scopes?kind=location|category|sub_category|print_batch` — branch choices with `need` and `total` counts.
- `GET /api/handheld/tagging/count?kind&id` — exact untagged/total count for one choice.
- `POST /api/handheld/tagging-jobs { clientJobId, scope: { kind, id }, method, dueDate? }` — creates a job for the signed-in person and handheld (at most 5,000 assets), freezes its asset list, idempotent on `clientJobId`.
- `GET /api/handheld/tagging-jobs/:id/assets` — returns the job summary and frozen asset list (`plannedEpc`, `printBatchItemId`, `neededTagType.prefixes`, `state`, `reason`).
- `POST /api/handheld/tags/bind` — accepts `jobId` and `clientOpId`, recounts open jobs holding the asset, and returns `409` with `holder: { assetId, code, name, place }` when the EPC is active on another asset.
- `POST /api/handheld/tagging-jobs/:id/assets/:assetId/{skip|problem|reset}` — per-asset status transitions, idempotent on `clientOpId`. Legacy `POST /api/handheld/tagging-jobs/:id/problem` stays as an idempotent wrapper.
- `POST /api/handheld/tagging-jobs/:id/finish` — records `finished_at` and returns live counts.
- `GET /api/handheld/tags/lookup?epc=` — returns `{ epc, holder }`.
- `POST /api/handheld/tags/move { epc, toAssetId, reason, jobId?, clientOpId? }` — moves an active tag off another in-scope asset onto `toAssetId` (re-opening completed jobs that held the old asset).

Web: `GET /api/tags/tagging-jobs`, `GET /api/tags/tagging-jobs/:id` (with paginated per-asset list and assignable branch users/devices), `PATCH /api/tags/tagging-jobs/:id` (assign user/device, due date), `POST /api/tags/tagging-jobs/:id/cancel`, and `PATCH /api/tags/tag-types/:id/prefixes`.

## 14. M6 Find missing & Transfers

- `POST /api/handheld/missing/:assetId/recover { recoveryMethod: 'signal_finder'|'barcode'|'visual', locationId?, moveToLocation?, condition?: 'good'|'damaged', note?, rssi?, clientOpId? }` — recovers an open missing case, optionally moves the asset to `locationId`, flags `damaged` condition, records a sighting, and is idempotent on `clientOpId`.
- `POST /api/handheld/missing/:assetId/not-found { locationId?, note, clientOpId? }` — records a `"not found here"` search attempt in `asset_history` and `activity_log` without closing the missing case; idempotent on `clientOpId`.
- `GET /api/handheld/transfers?branch=` — returns transfers for the working branch (`direction`: `out` for approved outgoing, `in` for `in_transit` / `partially_received` incoming, `done` for recent received/cancelled) with enriched item details (`assetId`, `barcode`, `locationName`, `categoryName`, `result`).
- `GET /api/handheld/transfers/:id?branch=` — returns one transfer and its items for `TR-02` / `TR-03`.
- `POST /api/handheld/transfers/:id/dispatch` & `POST /api/handheld/transfers/:id/receive` — accept `epcs` and/or `assetIds` (and `damagedEpcs` / `damagedAssetIds` on receive), respect `?branch=`, allow completing remaining items on `partially_received` transfers, and are idempotent on `clientOpId`.

## 15. M9 Sync center

- `GET /api/handheld/sync/packages?branch=` — returns all offline locations currently kept on the handheld for the working branch (`packages: [{ locationId, name, path, reason: 'task'|'manual', assetCount, downloadedAt }]`), merging assigned task locations with manually downloaded `app.offline_packages` rows.
- `POST /api/handheld/sync/conflicts?branch=` — records a handheld conflict decision (`{ clientConflictId, entityType, entityId, kind, clientPayload, serverReason, resolution: 'keep_mine'|'keep_server'|'send_to_admin', note? }`) idempotently on `clientConflictId`, persisting to `app.sync_batches`, `app.sync_conflicts` (`client_wins` / `server_wins` / `manual`), and `app.activity_log`.
- `GET /api/handheld/sync/conflicts?branch=` — lists conflict resolutions recorded by this handheld over the last 30 days.
- `POST /api/handheld/notifications/read?branch=` — marks `{ ids: uuid[] }` or `{ all: true }` notifications as read for the signed-in user (`app.notifications.read_at = now()`).
