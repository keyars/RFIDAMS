# Mobile app: implementation plan (React Native)

Status: **plan, decisions recorded in section 7; waiting for your go to start P0**. Source of truth for screens, rules and phases: [docs/mobile/MOBILE_APP.md](../mobile/MOBILE_APP.md) (identical copy at the repo root). Server contract in use today: [docs/HANDHELD-API.md](../HANDHELD-API.md).

## 1. What we are building

A React Native (TypeScript) app for the Chainway C72 / C66 handheld, 89 pages in 12 modules, offline first.

| Platform | Role | RFID reading |
| --- | --- | --- |
| **Android** | The real product, on the Chainway handheld | Built-in UHF reader through a native module |
| **iOS** | Testing only (simulator or iPhone): every screen that does not scan, sign-in, offline, sync | **None.** Scan actions show the alert "No scanner integrated" |
| Android phone or emulator | Testing | Same as iOS: no scanner, same alert |

Rule R1 stays as written: real scanning, tag writing and audits are Android-on-Chainway only. iOS is never shipped to users.

## 2. Changes to MOBILE_APP.md (it says "Android only", own repo, Antigravity)

| MOBILE_APP.md says | We do |
| --- | --- |
| "React Native, Android only" (§3) | React Native, **Android + iOS**. Same code; only the reader and the key store differ per platform |
| Separate mobile repo, unzip pack there (§1) | Same repo: **`apps/mobile`**. The pack is already at `docs/mobile/`; `DATABASE.md` is at `docs/DATABASE.md` |
| Built in Antigravity | Built here with Claude Code. Phases and prompts in §12 are used as written |
| Android Keystore (§8) | Android Keystore on Android; Keychain / Secure Enclave on iOS. Both give an EC P-256 key, which is what the server expects |
| "Done" only after a real handheld test (§1) | Same. Work tested on iOS / emulator is marked **Built, not device-tested** |

The no-tag-writing decision removes SC-09 and the write steps (§7). Everything else (rules R1–R6, decisions D1–D8, design system, sync, security, audit logic, screens, acceptance tests) is followed as written.

## 3. One reader interface, no fake data

The screens only know the §6.1 contract (`Reader.init`, `startInventory`, events and so on).

- **`ChainwayReader`** (Android on a Chainway handheld): the native module. The working one already exists in your other project (`~/RFIDSaaS/RFIDSaaS/native/chainway-c72/`: `ChainwayC72Strategy.kt`, `RfidHalModule.kt`, `RfidHalPackage.kt`, `RfidDeviceStrategy.kt`, with `DeviceAPI_ver20250209_release.aar` and `RfidAPI_V1_0_24.jar`, trigger key code 293 verified there). I copy those files into `apps/mobile/android/`, keep their SHA-256 provenance, and adapt them to the §6.1 contract and the §6.2 rules (100 ms batching, free on lock/background). I do not rewrite the reader from scratch.
- **`NoScannerReader`** (iOS, emulators, any non-Chainway phone): there is **no simulated reader and no fake tags**. `init` reports "not connected", the status bar shows the §5.1 red "not connected" state, and every action that needs the scanner (Start scan, Write tag, Signal finder, trigger) shows the alert **"No scanner integrated"** and does nothing. Camera barcode scanning is not added.
- Which one loads is decided in one place (`src/reader/index.ts`) by whether the Chainway module is present on the device, not by a hardcoded model name.
- Consequence: on iOS and emulators we can build and check every screen that reads and writes local data, sign-in, sync, offline, settings, reports and the shell. The scan engines (P5) and task flows that need reads can be built and unit-tested with test data inside automated tests only, and are **checked for real only on the Chainway handheld**.

## 4. Stack (suggestions in §3 accepted)

React Native (current stable, New Architecture) · TypeScript strict · React Navigation (native stack + bottom tabs) · `op-sqlite` with SQLCipher · FlashList · TanStack Query · Zustand · `react-native-svg` · bundled WAV sounds played natively · Plus Jakarta Sans and Inter bundled · key store and integrity as small native modules per platform. Design tokens come from `docs/mobile/tokens/tokens.json` (and §4 colours), not retyped.

Layout follows §3 of the pack, under `apps/mobile/`, with the native reader code in `apps/mobile/android/` and the iOS stubs in `apps/mobile/ios/`.

## 5. Server side: the biggest gap

MOBILE_APP.md §11 describes a *proposed* API (pull streams with cursors, one `POST /sync/batches` with idempotency keys). The server we built (HANDHELD-API.md) is different and smaller:

| Have today | Missing for the pack |
| --- | --- |
| Enrol, enrol status, signed requests, sign-in, PIN change, sign-out, heartbeat (settings, update, wipe), releases | Pull streams: **masters, locations, assets (with EPCs), employees, tasks of all types, categories** with keyset cursors and deleted rows |
| Audit tasks, expected list, audit sessions (reads, finish, resolve, confirm, abandon) | `POST /sync/batches` with per-item result, `Idempotency-Key`, `sync_batches` |
| Tagging jobs, bind, replace, problem; watchlist, sightings; transfers, check-outs, check-ins, moves; notifications fetch and ack | Offline packages (`/sync/packages`), conflicts and their resolution, `asset_create`, `issue`, `maintenance_log`, file upload, badge sign-in, offline PIN verifier support, telemetry, support report |

Recommendation: **keep the existing handheld routes and add the missing pieces** as a new server phase (called P3-server) with its own migrations and tests, before the app's P3. The existing routes keep working for the simulator. P1 and P2 do not depend on it.

## 6. Phases

Changed after review: the app is built **in the order a person meets it, starting from launch** (S-01 → S-08), not shell first. The pack's order (§12) is kept for everything after that. The launch flow uses the server routes that already exist (enrol, enrol status, sign-in, PIN change, heartbeat, wipe), so it does not wait for the local database.

| Phase | Builds | State |
| --- | --- | --- |
| P0 | Toolchain, project runs on iOS simulator and Android emulator | iOS done; Android build still to run (JDK 17 at `~/.jdks`) |
| P1 | Theme, shell, navigation, banners, placeholders for all routes | Built, checked on iOS |
| **L** | **Launch flow (M0): S-01 device check, S-02 enrol, S-03 approval, S-04 sign-in, S-05 create PIN, S-07 blocked states, S-08 auto-lock.** Native device key (EC P-256 in Keystore / Keychain), signed requests | **Built, being tested against the local API** |
| L-later | S-06 branch choice (needs a server list of the person's branches with task and asset counts), offline PIN sign-in and S-07 C (need the local database, P3), badge sign-in and QR enrolment (need the scanner, P2), signature check against the company release key | Waiting on P2, P3-server, P3 |
| P2 | Reader interface, `NoScannerReader`, `ChainwayReader` (copied and adapted), sounds, SD-02..05 | Next |
| P3-server | Pull streams, batch upload, conflicts, files, push tokens and FCM sending, branch list | Not started |
| P3 | Encrypted local database, pull, outbox, upload | Not started |
| P5 – P10 | As the pack (§12) | Not started |
| P11 | Security review and the 12 acceptance tests on a real C72 | Not started |

## 7. Decisions (your answers) and what is still needed

| Item | Decision |
| --- | --- |
| Non-scanner devices | Alert "No scanner integrated". No simulated reader, no fake tag list |
| No assumptions | Nothing hardcoded: server address, branches, reader power and session, auto-lock, offline limit, sounds, text size and all lists come from the enrolment QR, the server settings or the database. The only fixed values are the ones the pack fixes (rules R1–R6, the Chainway trigger code from the SDK project) |
| Network | The API runs on your laptop; the phone and the laptop share one Wi-Fi. See below |
| Chainway SDK | Taken from `~/RFIDSaaS/RFIDSaaS/native/chainway-c72/` (see §3) |
| EPCs (O4/O8) | **Factory-encoded tags.** The app never writes an EPC: the tag's own EPC is read and bound to the asset. Tag writing (SC-09, encode a blank tag, TA-02 method 2, TA-06 write step) is **removed** from the build, and the "Write tag" tool is hidden |
| Tag locking (M2) | None. No access password anywhere |
| Push notifications (M3) | **Required**: Firebase Cloud Messaging on Android. Fetch on sync stays as the fallback |
| Offline PIN (M4) | **Required**: the verifier is kept after sign-out, as the pack's offline sign-in needs it |

**Will the phone reach the laptop? Yes, if these hold:**
1. Phone and laptop are on the same Wi-Fi and the router does not isolate clients (guest networks often do).
2. The API listens on the network, not only localhost: today `HOST` defaults to `127.0.0.1`, so it must be started with `HOST=0.0.0.0`. The app reaches it at `http://<laptop address>:<port>` (your laptop is `192.168.0.109` right now; it can change, so the address is **never fixed in the app**: it comes from the enrolment QR, or is typed once).
3. `HANDHELD_SERVER_URL` is set to that address, because it is what goes into the QR (today it defaults to the web address, which is not the API).
4. macOS firewall allows incoming connections for node.
5. Plain `http://` is needed because there is no certificate on a laptop. The pack says HTTPS only with pinning (§8); I will allow plain HTTP **only** in builds marked "internal testing" and only for private network addresses, and keep pinning for production. Android needs a cleartext allowance and iOS the local-network permission and an App Transport Security exception for the same builds.
6. The phone's clock must be within 5 minutes of the laptop's (signed requests).

**Push notifications: what it takes.**
- FCM needs a Firebase project (free) with the Android app registered, a `google-services.json` in the app, and a service-account key on the server so it can send. The server and the handheld both need internet access to Google; the laptop-only network is not enough for push, only for the API.
- The Chainway handheld must have Google Play services. Some Chainway builds do not. Needs checking on the real device. If it has none, the app falls back to fetch-on-sync (already supported by the server) and says so in Settings.
- The server needs: a table for device push tokens, an endpoint to register the token (signed, per device), sending when a handheld notification is created, and removal of the token on wipe or sign-out. iOS push is not built (iOS is for testing only).

**Still needed from you:**
1. A **Firebase project** (or your OK for me to explain the 5 steps to create it): its `google-services.json` and a service-account key. Not needed for P0 to P4.
2. Your OK to install on your computer: JDK 17 (you have 19 and 1.8; React Native Android needs 17), Watchman (`brew install watchman`), and any missing Android SDK pieces. Xcode, CocoaPods, iOS simulators, Android build-tools 36 and NDK 27 are already there.
3. The Chainway handheld on USB with developer mode on, when we reach P2 (a real check).
4. Confirm which version of React Native: your other project uses **0.86.3 with Expo 57**. I suggest the same, so the copied Chainway module compiles unchanged. Say if you prefer plain React Native without Expo.

## 8. Not a problem, noted

- `.agents/rules/40-handheld-ui-design.md` is mentioned in §1 of the pack but is not in the repo. The design rules are in §4 and the tokens file, so nothing is lost.
- Certificate pinning (§8) needs a development exception for the local server and a real certificate for production. The API must listen on the network address (not only localhost) for a phone to reach it.
- iOS has no key attestation. The server will treat an iOS enrolment as a test device (shown clearly in Devices) and never in production.
