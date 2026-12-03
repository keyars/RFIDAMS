# Devices

**Sidebar item:** Devices · **Module colour:** Indigo #4338CA · **Design source:** `source/Devices.dc.html`

## Purpose
Chainway handheld fleet: status, enrolment, remote settings, app releases.

## Layout
- Header: Upload APK, **+ Enrol handheld**.
- Tabs: **Handhelds** (status KPI cards Online / Syncing / Offline / Disabled; filters; table with status dot badge, signed-in user, branch, battery bar, app version (outdated in red), waiting to sync, last seen), **Enrolment** (4 steps + codes table with status and Cancel), **App releases** (min allowed version + signing key banner; release cards with rollout bars, Pause, Roll out to all).
- Handheld detail: header card with Sign user out and **Disable or wipe**, 4 stat cards, **Remote settings** (RFID power, Gen2 session, scan mode, auto-lock, allowed branches, offline limit), **Recent activity**.

## Tabs, views and windows
- Windows: **Enrol a handheld** (branch, device name, profile, QR + code, 15-min countdown), **Disable or wipe** (radio choice, reason), **Upload app release** (signed APK check, notes, rollout group, install timing).

## Rules shown in this design
- One-time single-use enrolment codes; the handheld creates its own key pair; an admin approves the device.
- Only APKs signed with the company release key are accepted; SHA-256 checked before install.

## Screenshots
- `screenshots/18-devices--handheld-detail.png`
- `screenshots/18-devices--tab-app-releases.png`
- `screenshots/18-devices--tab-enrolment.png`
- `screenshots/18-devices--window-disable-or-wipe.png`
- `screenshots/18-devices--window-enrol-handheld.png`
- `screenshots/18-devices--window-upload-apk.png`
- `screenshots/18-devices.png`

## Exact text in the design
Use these strings as written (they were checked for plain, consistent wording). Values in tables and cards are sample data.
- **Headings:** "CW-C72-014", "Remote settings", "Recent activity on this handheld", "How enrolment works", "Enrolment codes"
- **Column headers:** "Handheld", "Status", "Signed in", "Branch", "Battery", "App", "Waiting to sync", "Last seen", "Code for", "Created by"
- **Buttons:** "Upload APK", "+ Enrol handheld", "← All handhelds", "Sign user out", "Disable or wipe", "Save settings", "Create enrolment code", "Cancel", "Pause", "Roll out to all", "×"
- **Field labels:** "Branch", "Device name", "Settings profile", "Disable", "Wipe app data and remove", "Reason (kept in the activity log)", "What's new", "First roll out to", "Install"

Data-driven strings (tab names, status labels, filter chips, window titles) are in the `renderVals()` block of the source file.
