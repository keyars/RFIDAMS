# Devices module — implementation plan

Status: **built on 2026-12-05** (not yet committed). Sections 2 onward describe the state before the build. Protocol: [HANDHELD-API.md](../HANDHELD-API.md).

Sources: [design page](../design/pages/17-devices.md), [design source](../design/source/Devices.dc.html), the `18-devices*` screenshots, [DATABASE.md §12–13](../DATABASE.md), and the code and dev database as of 2026-12-05.

Not covered: the Android app itself, offline sync, and testing with a real handheld or a real signed APK.

## 1. What the module is for

Control of the Chainway handheld fleet: which handhelds are allowed in, what state each is in, how each is set up, and which app version it runs. Only approved handhelds can scan, and a lost one can be shut out and erased.

## 2. Where we are

| Area | Today |
| --- | --- |
| Screen | [DevicesPage.tsx](../../apps/web/src/pages/devices/DevicesPage.tsx) is entirely hard-coded: handhelds, codes, QR picture, releases. Buttons only show a message. |
| Web API | No `/api/devices/*` routes. |
| Handheld API | Scanning routes exist (tags, audits, operations, sightings). There is no enrolment, handheld sign-in, status report, settings pull or app update. |
| Tables | All exist (`devices`, `device_profiles`, `device_enrolment_codes`, `device_telemetry`, `apk_releases`, `apk_rollouts`). 48 devices and 4 releases are seeded. Codes, telemetry and rollouts are empty. |
| Releases | The 4 rows point to an APK file that does not exist. |
| Device keys | Seeded devices have placeholder text instead of real keys. |
| Used elsewhere | Dashboard, sidebar footer, audit and transfer handheld pickers, missing watchlists, the Handheld usage report. |

### Security gap to close first

[requireDevice](../../apps/api/src/routes/handheld-tags.ts) trusts the `x-device-id` header, and the handheld routes use the ordinary web session. **Anyone signed in to the web who knows a device ID can post scans, bind tags and record check-outs as that handheld.** Device IDs are visible in web responses. The data model already expects each handheld to hold a private key and sign its requests (`devices.public_key`); this is not implemented. Disabling or wiping a handheld means little until it is.

## 3. Scope

The Chainway app is not in this repository. This plan builds the **web screens, the server side of every handheld action, and a simulator** that behaves like a real handheld, plus a written protocol for whoever builds the app.

| In | Not in |
| --- | --- |
| Handheld list, detail, remote settings, activity | The Android app itself |
| Enrolment, approval, disable, wipe, sign-out | Offline data download and sync engine (`offline_packages`, `sync_cursors`, conflicts): its own later phase |
| App releases, rollout, minimum version | Push messaging; handhelds learn of changes at their next status report |
| Handheld PIN sign-in and signed requests | Handheld badge sign-in |

## 4. Rules

### 4.1 Status

Worked out in one place and used by Devices, Dashboard, sidebar and the report, so they cannot disagree.

| Shown | Rule |
| --- | --- |
| Waiting for approval | `pending_approval` |
| Online | Active, reported in the last 15 minutes, nothing waiting |
| Syncing | Active, reported in the last 15 minutes, `pending_upload_count > 0` |
| Offline | Active, not reported for 15 minutes |
| Disabled | `disabled` (includes "wipe requested" and "wipe waiting for handheld") |
| Wiped | Removed; hidden unless the status filter asks for it |

The four cards never overlap. Dashboard and sidebar "online" = Online + Syncing. "Online · audit running" on the detail page comes from a live scan session.

### 4.2 Enrolment

1. An administrator picks branch, device name and settings profile. The server makes a one-time code (6 characters, shown as `K7Q-49M`) and a QR holding the code and server address. Only its hash is stored. It expires in 15 minutes.
2. The handheld creates its own key pair and sends the code, public key, serial number, model and versions, signed with the new key.
3. The device appears as **Waiting for approval** with its serial number. The code row gains **Approve** and **Reject** (the design shows only Cancel, but an approval step needs a button).
4. After approval it can sign users in.

Guards: name and serial unique per company; the code works once; failed attempts are limited per address; a rejected or wiped handheld can enrol again with a fresh code and key.

### 4.3 How a handheld proves who it is

- Every handheld request is signed with the device key over method, path, body hash, time and a random value. Requests older than 5 minutes or repeated are refused.
- The user signs in on the handheld with user ID and PIN (79 users already have PINs). This gives a handheld session tied to that device; web cookies stop working on handheld routes.
- PIN attempts lock after repeated failures, using the existing login-attempt records.
- Sign-in is refused if the device is not active, the user has no access to its allowed branches, or the app is below the minimum version.
- No switch turns signing off in production.

### 4.4 Disable, wipe, sign out

| Action | Who | Effect |
| --- | --- | --- |
| Sign user out | `device.manage` | Ends the handheld session. Data waiting to sync stays on the handheld. |
| Disable | `device.manage`, reason required | Blocks sign-in and uploads at once. Can be enabled again. |
| Wipe and remove | Requested with `device.manage`, **approved by a different person** with `device.wipe` | Disabled at once. After approval the handheld is told to erase itself at its next contact, confirms, and becomes Wiped. A lost handheld that never returns stays "waiting"; its key is already refused for everything else. |

Reasons go to the activity log. A wipe request can be withdrawn before approval.

### 4.5 Remote settings

Effective settings = profile values, replaced by any per-device change (`settings_override`). The page marks changed values and offers **Reset to profile**.

| Setting | Allowed values |
| --- | --- |
| RFID read power | 5–30 dBm |
| Gen2 session | S0–S3 |
| Default scan mode | RFID, Barcode |
| Auto-lock | 1, 2, 5, 10, 15, 30 minutes |
| Allowed branches | Any of the company's branches; at least the device's own |
| Offline limit | 24, 48, 72, 168 hours |

"Applied at next sync": the page shows whether the handheld has confirmed the latest version. **Allowed branches is enforced by the server**, not only by the app: scans outside them are refused. Profiles get a small **Settings profiles** window (create, edit, retire), because enrolment asks for one and only "Standard" exists.

### 4.6 App releases

- **Upload:** a signed APK, up to 200 MB. The server verifies the Android signature (scheme v2/v3, including the content digest), checks the signing certificate equals the company release key, reads version name and code from the file, computes SHA-256 and rejects a version code that already exists. The window shows these results before **Start rollout**.
- **Release key:** the certificate fingerprint is set once by a Company Admin. Uploads are refused until it is set.
- **Rollout groups:** Pilot (handhelds marked as pilot), 10% (a stable selection, the same handhelds each time), All.
- **Actions:** Pause, Resume, Roll out to all, Withdraw. One rollout at a time.
- **Install:** when no audit is running, or required at next sign-in.
- **Minimum allowed version:** older apps cannot sign in. Changing it first shows how many handhelds it would block.
- **Download:** only by an approved handheld, with a signed request; the handheld checks SHA-256 before installing.
- **Progress:** "installed" is counted from the version each handheld reports, not a stored number. Failed installs are recorded with the reason.
- **Badges:** Pilot, Stable, Replaced, Blocked are derived from rollout state and minimum version.

## 5. Screens

| Screen | Content |
| --- | --- |
| Handhelds | 4 status cards (click to filter); Branch, Status, Model, App version filters; search; paged table; outdated version in red; export CSV |
| Handheld detail | Header with Sign user out, Disable or wipe (or Enable); Battery, Waiting to sync, Storage, App version; Remote settings; Recent activity |
| Enrolment | Four steps; codes table with Approve, Reject, Cancel; live countdown |
| App releases | Minimum version and signing key banner; release cards with rollout bars and actions |
| Windows | Enrol a handheld (real QR, countdown, turns to "Waiting for approval" by itself), Disable or wipe, Upload app release, Settings profiles |

- The top-bar branch filters handhelds and codes, as in the other modules. Releases are company-wide.
- Lists refresh every 30 seconds while open and show a Live dot.
- Detail URL is `/devices/handhelds/:id` with the real ID. The "Sample data" label goes.
- A value never reported shows "—". Battery "hours left" appears only once enough readings exist to estimate it.
- Buttons a person may not use are not shown. The server checks regardless.

## 6. API

**Web** (`/api/devices`)

| Route | Permission |
| --- | --- |
| `GET /`, `GET /summary`, `GET /:id`, `GET /:id/activity`, `GET /export` | `device.read` |
| `GET/POST /enrolment-codes`, `POST /enrolment-codes/:id/cancel`, `POST /:id/approve`, `POST /:id/reject` | `device.enrol` |
| `PUT /:id/settings`, `PATCH /:id` (name, branch, profile, pilot), `POST /:id/sign-out`, `/disable`, `/enable`, `/wipe-request`; profiles | `device.manage` |
| `POST /:id/wipe-decision` | `device.wipe`, not the requester |
| `GET /releases` | `device.read` |
| `POST /releases/check`, `POST /releases`, `/releases/:id/pause`, `/resume`, `/expand`, `/withdraw`, `PUT /releases/minimum`, `PUT /releases/signing-key` | `device.release_manage` |

**Handheld** (`/api/handheld`, all signed)

| Route | Does |
| --- | --- |
| `POST /enrol` | Redeem a code |
| `GET /enrol/status` | Approved yet? |
| `POST /sign-in`, `/sign-out` | PIN sign-in |
| `POST /heartbeat` | Battery, storage, versions, waiting count; returns settings, update offer, and disable/wipe commands |
| `POST /wipe/confirm` | Erased |
| `GET /releases/:id/download`, `POST /releases/:id/result` | Update |
| Existing scanning routes | Move to the signed check |

## 7. Security

- Branch scope applied in every query: `devices` and related tables are filtered only by company in the database. A branch manager sees and manages their own branches; a handheld outside them returns "not found".
- Moving a handheld to another branch needs access to both.
- Enrolment is the only unauthenticated route: rate limited, constant error message, hash lookup through a database function like the existing sign-in lookups.
- APK upload: size limit, content decides the type, stored outside the web root, never served without a permission or device check.
- Codes, PINs and session tokens are never stored or logged in plain text.
- Every enrolment, approval, setting change, disable, wipe, release and rollout action is written to the activity log with who and why.
- Actions that change a device use version checks, so two administrators cannot overwrite each other.

## 8. Speed

48 handhelds today; designed for 2,000.

- Lists and detail under 300 ms, paged.
- Heartbeat every 60 seconds, under 50 ms: one update on `devices`; telemetry history written at most every 5 minutes.
- Telemetry kept 6 months in monthly partitions, with a job that creates new partitions and drops old ones.
- APK upload and download are streamed, not held in memory.

## 9. Database changes (new migrations from 0035)

| Change | Why |
| --- | --- |
| `device_profiles.default_scan_mode` | The design's RFID / Barcode setting has no column |
| `devices`: `is_pilot`, `storage_used_bytes`, `storage_total_bytes`, `settings_version`, `settings_applied_version` | Pilot group, Storage card, "applied" state |
| `device_request_nonces` (short-lived) | Stop repeated requests |
| `apk_install_results` | Failed installs and reasons |
| `sessions`: index for handheld sessions by device | Sign out and "Signed in" |
| Release key and minimum version in `companies.settings.devices` | Company-wide rules |
| Pre-sign-in functions for enrolment and handheld sign-in; wipe approval rule | Security |

Seeded data: sample releases get a note that no file exists; seeded handhelds stay as history and must enrol again before they can call the server.

New libraries: one for QR codes and one to read ZIP (APK) files. Signature checking uses Node's own cryptography.

## 10. Build order

1. Migrations, status rule, and the handheld simulator's key handling.
2. **Signed requests and PIN sign-in;** move the existing handheld routes, tests and simulator to them.
3. Handheld list, detail, activity; replace the sample screen; point Dashboard, sidebar and report at the shared rule.
4. Enrolment and approval with real QR.
5. Heartbeat, remote settings, profiles, branch enforcement.
6. Sign out, disable, enable, two-person wipe; offline and enrolment notifications.
7. Releases: upload and verification, rollout, minimum version, download.
8. Write `docs/HANDHELD-API.md`; update DATABASE.md; full test pass.

Steps 2 and 7 carry the most risk.

## 11. Testing

- **API:** every route per role and branch; enrolment expiry, reuse and cancellation; bad signature, old and repeated requests; web session refused on handheld routes; disabled and wiped devices refused everywhere; self-approval of a wipe refused; settings merge and branch enforcement; APK with wrong key, altered content, duplicate version; rollout group selection; minimum version blocking sign-in.
- **Agreement:** Devices cards, Dashboard, sidebar and the Handheld usage report give the same counts per branch.
- **Simulator:** `sim:handheld enrol`, `heartbeat`, `fleet` (keeps several handhelds online for demos), `update`, run end to end.
- **Browser:** enrol → approve → appears online; change a setting → confirmed; disable; request and approve a wipe; upload → roll out → pause. Accessibility and narrow-screen checks. [17-devices.spec.ts](../../apps/web/tests/e2e/17-devices.spec.ts) is rewritten for live data.
- Existing audit, tag, missing and operations tests must still pass after step 2.

**Limit:** without the real app and a physical handheld, the protocol is proven only against the simulator. APK checking needs one real signed APK to be proven against Android's own signer.

## 12. Questions (with recommendations)

| # | Question | Recommendation |
| --- | --- | --- |
| 1 | Is someone building the Chainway app, and does it already send requests in some way? | If there is no app yet, define the protocol as above. If there is one, share how it signs in before step 2. |
| 2 | Require signed requests now? | **Yes.** It closes the gap in §2. |
| 3 | Who approves a wipe when there is one Company Admin? | Another person with `device.wipe` is required; add a second Company Admin. No self-approval. |
| 4 | Minimum allowed version: the design says 2.3.0, the data marks 2.4.1 | Keep it a setting, start at 2.3.0, so 2.4.0 handhelds are not blocked. |
| 5 | Can you provide a signed APK and the release certificate fingerprint? | Needed to prove step 7. Until then it is tested with test-signed files. |
| 6 | Include the offline sync engine now? | **No**, plan it with the app. |
| 7 | Reports work and the later fixes are not committed | Commit them before starting, so Devices changes stay separate. |
