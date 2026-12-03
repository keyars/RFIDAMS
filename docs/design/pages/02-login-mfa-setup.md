# First-time two-step setup

**Sidebar item:** Login › setup · **Module colour:** none (sign-in) · **Design source:** `source/Login-MFA-Setup.dc.html`

## Purpose
First sign-in: the user adds an authenticator app and saves recovery codes.

## Layout
- Same split screen as Login. Card step 1: QR code + manual key, 6-digit code input, "Verify and continue".
- Step 2: recovery codes grid with Copy / Download .txt / Print, a checkbox "I have saved these codes", then "Finish and open the dashboard" (disabled until ticked).

## Tabs, views and windows
- Step 1 QR → Step 2 recovery codes → Dashboard.

## Rules shown in this design
- Recovery codes are shown once. Each works once.

## Screenshots
- `screenshots/02-login-mfa-setup--recovery-codes.png`
- `screenshots/02-login-mfa-setup.png`

## Exact text in the design
Use these strings as written (they were checked for plain, consistent wording). Values in tables and cards are sample data.
- **Headings:** "Every asset, every location, one register.", "Set up two-step verification", "Save your recovery codes"
- **Column headers:** —
- **Buttons:** "Verify and continue", "Download .txt", "Copy", "Print", "Finish and open the dashboard", "← Back"
- **Field labels:** "Enter the 6-digit code the app shows", "I've saved these codes somewhere safe"

Data-driven strings (tab names, status labels, filter chips, window titles) are in the `renderVals()` block of the source file.
