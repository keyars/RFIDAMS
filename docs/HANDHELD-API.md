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
