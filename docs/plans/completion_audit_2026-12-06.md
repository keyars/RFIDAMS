# Completion audit: what is not finished or still fixed

Date: 2026-12-06. Status: **parked**. To be worked on after the Android scanner app is completed.

How this was made: every module was read in the code (web screens, API routes, database) and checked against what the screens show. Pages were not clicked through in a browser. All API test suites passed on this date.

Every module's screens load their data from the database. The gaps below are specific items.

## A. Not built yet

| # | Item | Detail |
|---|---|---|
| A1 | Android scanner app | The server side exists (`handheld-*` routes, enrolment, signed requests, a simulator). There is no app, so none of it has been tried with a real scanner. The app must accept both label link and `LOC:` code forms (see DATABASE.md §21b). |
| A2 | Integrations | The ERP, single sign-on and email connector cards only store a choice and a host. The screen says "not built yet, so nothing is sent". API keys and webhooks are real. |
| A3 | Email sending | SMTP is not set up. Invites and password-reset links are only shown to copy. The notification email channel and scheduled report emails send nothing. |
| A4 | Backups card | Nothing in the code writes backup status, so the card is always empty. Restore requests are recorded and approved by a second administrator, but someone must run the restore outside the app. |
| A5 | Photos and attachments | Assets have no photos or attachments; users have no avatars. The company logo exists but only appears on the Settings page. |
| A6 | Earlier plans, left out | Encryption-key rotation command (the `mfa_key_id` column is ready), passkeys or hardware keys, SMS or email codes, handheld two-step. |

## B. Saved but not used

| # | Item | Detail |
|---|---|---|
| B1 | Company settings not applied in the web app | Date format, time zone, brand colour and logo are stored but unused by the screens. About 160 places format dates and numbers as fixed `en-US` or `en-GB`. The reports engine and server-side checks do use time zone, currency, financial-year start and the security settings. |
| B2 | "Found from lost" auto-recover | Saved under Audit rules; nothing reads it. |
| B3 | "Issue reason" lookup list | Editable in Masters; no screen or API uses it. |
| B4 | Asset condition | Fixed list (New, Good, Fair, Poor, Damaged) in the asset form and filter. The editable "Condition" list in Masters is used only by Maintenance. |
| B5 | Vendor payment terms | Fixed list in the Masters screen. |

## C. Fixed values in the code

| # | Item | Detail |
|---|---|---|
| C1 | Currency "AED" | Typed in about 20 places: asset form, import preview, money formatters, dashboard "Net book value (AED)" label, API defaults. Should follow the company currency. |
| C2 | Time zone and location code | Locations default to `Asia/Dubai` (screen and API). The Locations page opens on a location coded `DXB-TA-F03` if it exists. |
| C3 | Dashboard presets | Preset names (Company Admin, Branch Manager, Auditor, Finance) and their widgets are in the screen code, not tied to the real roles. |
| C4 | Permission table in the web app | A fixed table translates database permissions into screen-access keys. A new permission needs a code change. |

Fixed lists judged fine and not to be changed: statuses, tag surfaces, custom-field types, labels-per-file counts.

## D. Leftovers to clean

| # | Item |
|---|---|
| D1 | Login page still shows "Preview error state" and "First sign-in? Preview setup" links to everyone. |
| D2 | `apps/web/src/services/apiClient.ts` is an unused mock-data client with a sample-data switch. |
| D3 | Dev-only code: the sample-data badge setting (hidden on every page today), the `setRole` preview in the sign-in context, unused styles for the old top-bar search. |
| D4 | `docs/design/IMPLEMENTATION-PLAN.md` still mentions the removed Components showcase. |

## E. Not yet done from earlier work

| # | Item | Detail |
|---|---|---|
| E1 | Search at 1,000,000 assets | The speed check was not run (low disk space). At 106,807 assets: asset search 25–75 ms, exact scan 3–4 ms, two-word search about 265 ms (may pass the 250 ms target at 10 times the data). |
| E2 | Assets list search | `/api/assets?q=` is slower than the top-bar search on very large data (row security stops the trigram indexes being used). The fix is to reuse the `app.search_assets_*` functions. |
| E3 | Real-device checks | Nothing tried with a real phone camera or authenticator app, a real scanner, or a phone on the network. The dev server listens on localhost only; phone testing needs `host: true`. |
| E4 | Uncommitted work | Performance work, public links, Masters adjacent panel, global search, two-step sign-in and the showcase removal are all uncommitted. |

## Suggested order when work resumes

1. Small, own-settings fixes: B1, C1, C2, C3, D1 to D4.
2. Lookup-driven lists: B4, B5, B2, B3.
3. Decisions needed from you: A2 to A5 (which email service, which ERP and SSO providers, backup source, whether photos are wanted).
4. E1 and E2 once a larger disk or scratch database is available; E3 together with the Android app testing.
