# Settings module — implementation plan

Status: **built** (see section 13 for what is and is not covered). Sources: [design page](../design/pages/19-settings.md), [design source](../design/source/Settings.dc.html), the `20-settings*` screenshots, [DATABASE.md §15–16](../DATABASE.md), and the code and dev database as of 2026-12-06.

## 1. What the module is for

One place where a Company Admin sets the rules the whole system follows: company details, how numbers are made, audit rules, sign-in security, who is told about what, outside connections (API keys, webhooks, ERP, SSO, email), and how long data is kept. A setting that is saved but not obeyed is worse than no setting, so **every setting on the page must change behaviour somewhere**, and this plan lists where.

## 2. Where we are

| Area | Today |
| --- | --- |
| Web page | [SettingsPage.tsx](../../apps/web/src/pages/settings/SettingsPage.tsx) (1,174 lines) is a **mock**: all seven sections show fixed text ("Example Trading LLC", "Power BI reporting" key, a webhook to erp.company.example). Nothing loads or saves. |
| Web API | **None** for Settings. No `/api/settings`, `/api/api-keys`, `/api/webhooks`, `/api/integrations`. |
| Company row | Real: Al Noor Holdings LLC, AED, Asia/Dubai, `DD MMM YYYY`, English, no logo, no address or tax number. `companies.settings` holds audit, security, retention, branding, operations, missing, devices. |
| Numbering | 11 rules exist. Transfers, check-outs, disposals, write-offs, audit plans and sessions, print batches and tagging jobs **do use** the rule's pattern and counter. **Asset IDs do not**: they are made as "highest AST- number + 1", and the asset rule's counter (250000) is unused. Maintenance and issue rules exist but nothing uses them yet. Only the `{seq}`, `{seq:N}` and `{yyyy}` parts are understood; `{branch}`, monthly reset and branch-specific rules are not. |
| Audit rules | Only `found_from_lost_auto_recover` is read (Missing). The other four (`default_frequency_days`, `auto_complete_idle_seconds`, `require_reviewer_note_when_missing_pct_over`, `misplaced_action`) **are stored but nothing obeys them**. The mock also shows rules the database has no place for (high-value frequency, "missing after N audits", tolerance). |
| Security | Now used: password length, wrong-attempt limit, lock minutes, PIN length (Users build). **Not obeyed**: two-step mode (always required), session idle minutes (not enforced; access token is 15 min, refresh 7 days), allowed IP addresses, badge sign-in, offline limit (devices use their own profile value), sign-in alerts. |
| Notifications | `notification_rules` has 9 rows. Code sends 14 different events; only the **In app** column is read, and events with no row default to on. **Email and Handheld columns do nothing**: no mail sender and no handheld push exist. Recipient roles (`recipient_role_ids`) are stored but never read. |
| Integrations | Tables `api_keys`, `webhooks`, `webhook_deliveries`, `integrations`, `restore_requests` exist and are **empty with no code**. No API-key sign-in path, no webhook sender, no ERP/SSO/email code. |
| Data and backups | Retention values are stored (activity 84 months, scan reads 24, exports 7 days) but **no job applies them** (only Devices housekeeping exists). `exports` has 266 rows. No backup status source and no export-all job. |
| History | `settings_history` has 50 rows, written only by the Missing and Operations rules windows. |
| Permissions | `settings.read` and `settings.manage`: Company Admin only. `integration.manage` and `backup.restore` exist; check which roles hold them. |
| Already edited elsewhere | Missing rules (Missing page), Operations rules (Operations page), Device rules (Devices page). Settings should **link to them, not duplicate them**. |
| App-wide use of company values | Currency is read from the company by Missing, Disposals and Maintenance. Time zone is used by report schedules. **Date format, fiscal-year start, language and primary colour are not used by the web app**, and the logo is not shown anywhere. |

## 3. Scope

| In | Not in |
| --- | --- |
| Company details and logo; web app uses currency, date format, time zone, colour and logo from it | Multi-company switching |
| Numbering: edit pattern and next number per kind, live example, asset IDs through the rule, optional per-branch rules, reset by year or month | Re-numbering existing records |
| Audit rules: the four stored rules, each obeyed by the audit code | Rules the database has no field for, unless you approve (question 4) |
| Security: all stored rules obeyed (session idle, two-step mode, IP allowlist, offline limit, badge sign-in flag) | Single sign-on sign-in flow (the card is stored and tested, not a working login; question 6) |
| Notifications: event grid with real events, recipient roles, In app working; Email and Handheld stored and honoured the day a sender exists | Sending real email or handheld push (question 1) |
| API keys: create (shown once), list, revoke; keys sign in to a small read API | A large public API (only the routes named in 6) |
| Webhooks: add, edit, delete, test, signed delivery, retries, delivery list | Delivering to private addresses (blocked by design) |
| Integrations cards: save settings and test the connection | Real ERP and email connectors (question 1, 5) |
| Data and backups: retention applied by a daily job, "Export all company data", backup status from real jobs, restore request with second-admin approval | Running the actual database restore (an operations task; the app records and approves the request) |
| Every change in `settings_history` and the activity log | |

## 4. Rules

### 4.1 Who can do what

- Open Settings: `settings.read`. Save anything: `settings.manage`. API keys, webhooks, integration cards: `integration.manage`. Restore: `backup.restore`. Company Admin holds all four; nobody else gets them in this build.
- Settings are company-wide, so the top-bar branch filter does not apply (except per-branch numbering, 4.3).

### 4.2 Saving

- One section saves at a time. The page shows **Discard** and **Save changes** and warns before leaving with unsaved changes.
- The server checks every value (type, range, allowed words) and refuses a bad one with a plain message. The browser checks the same limits first.
- Two admins editing at once: each section carries a version; a stale save is refused with "Someone else changed this. Reload."
- Each save writes **one** `settings_history` row (section, before, after, who) and one activity-log entry that says what changed in words ("Lock after wrong attempts: 5 → 3").
- Changes take effect at once. Where a change would lock people out (see 4.6) the page says so before saving.

### 4.3 Company

- Fields: name, short code, address, tax number, currency, financial-year start month, time zone, date format, default language, logo, primary colour.
- Currency is **locked once assets have values** (changing it would silently re-label money). Shown with the reason.
- Short code is unique and used in asset IDs only when the pattern has `{company}`.
- Logo: PNG or SVG or JPG up to 1 MB, stored in the files bucket (no scripts in SVG: sanitised). Shown in the sidebar, login page and PDF/CSV report headers.
- The web app reads currency, date format, time zone, colour and logo from the company once per sign-in (and on save), replacing the fixed "AED" and "DD MMM YYYY" in the code.

### 4.4 Numbering

- Pattern parts: `{seq}`, `{seq:N}`, `{yyyy}`, `{yy}`, `{mm}`, `{branch}` (branch code), `{company}` (short code). A pattern must contain `{seq}` and may not make an empty or over-40-character result.
- Live example uses the real next number and today's date.
- **Next number can only go up**, and never below the highest number already used for that kind (checked against the real records).
- Reset period never / yearly / monthly: the counter returns to 1 on the first use after the period turns.
- Asset IDs: new assets take their number from the rule (today's "max + 1" is dropped), with the counter set safely above existing codes by the migration.
- Optional **per-branch rule** for a kind (unique per branch). A branch rule wins over the company rule.
- Taking a number is one `UPDATE … RETURNING` in the same transaction (already the pattern), so no two records share a number.
- RFID EPC and barcode value are **not** free patterns: the EPC format is fixed by the tag standard (Tags module). The mock rows for them become read-only "how tags are numbered" notes.

### 4.5 Audit rules

| Setting | Obeyed by |
| --- | --- |
| Default audit frequency (days) | Audit plans and "due" dates for locations without their own frequency |
| Auto-complete after idle (seconds) | Sent to handhelds in settings; the audit session closes when no new tag for this long |
| Reviewer note needed when missing % is over | Review screen: approving an audit above this needs a note |
| Found in a wrong place: flag to move / move automatically / ignore | Audit result handling |
| Found-from-lost auto recover | Already obeyed (Missing) |

### 4.6 Security

| Setting | Obeyed by | Note |
| --- | --- | --- |
| Two-step: everyone / admins only | Login and the setup page | Switching to "admins only" does not remove existing two-step from anyone |
| Session idle minutes | Every web request: no activity for this long ends the session | Minimum 5 |
| Password minimum length, wrong attempts, lock minutes | Already obeyed | Range 8–64, 3–10, 1–1440 |
| PIN length | Already obeyed | 4–8; existing PINs keep working until changed |
| Handheld offline limit hours | Sent to handhelds; also the "silent" test for offline notices | Replaces the per-profile fixed value as the default |
| Badge sign-in | Stored and sent to handhelds; the handheld app supplies the feature | Setting stays off until the app supports it |
| Allowed IP addresses (CIDR) | Web sign-in and web API requests | **Lock-out guard**: you cannot save a list that does not include your current address. API-key IPs are separate. |

### 4.7 Notifications

- The grid lists the **events the system really sends** (14 today, with module and plain wording), not the mock's invented ones. A migration adds missing rules so every event has a row.
- Per event: In app, Email, Handheld, and recipient roles. Recipients still narrow by branch where the event has a branch (as today).
- In app is obeyed now. Email and Handheld are saved and shown with "Not available yet" until a sender exists; saving them is allowed so the choice is kept.
- "Who gets it" pickers show roles; an empty list means the event's built-in recipients.

### 4.8 API keys

- Create: name, access (a fixed list of read/write scopes), expiry (none, 30, 90, 365 days or a date), allowed IPs. The key `rak_` + 40 random characters is **shown once** with Copy; only its SHA-256 and first 8 characters are stored.
- A key can never have more scopes than the person who creates it holds.
- List shows prefix, access, last used (updated at most once a minute), status. Revoke is immediate and cannot be undone.
- A key authenticates `Authorization: Bearer rak_…`, is rate-limited, checked against expiry, revocation and its IP list, and every call is logged with the key as actor.
- First scopes and routes (small on purpose): read assets, read locations, read reports data (`GET /api/v1/assets`, `/locations`, `/reports/:key`), create assets (`POST /api/v1/assets`, one at a time). More later, behind the same scopes.

### 4.9 Webhooks

- HTTPS only; addresses that resolve to private, loopback or link-local ranges are refused when saving **and again at delivery** (stops DNS tricks).
- Events chosen from a fixed list (`asset.created`, `asset.updated`, `asset.disposed`, `asset.missing`, `audit.approved`, `transfer.received`, …), each sent when the matching change commits.
- Each delivery is signed `X-Signature: sha256=…` (HMAC-SHA256 of the body with the webhook secret, shown once, stored encrypted) with a timestamp header.
- Delivery: 10-second timeout, retried with growing waits for up to 24 hours, then marked failed. Each attempt is a `webhook_deliveries` row. A webhook failing for 24 hours is paused and the admins are notified.
- "Send test event" button sends a sample and shows the response code.
- Deliveries are kept 3 months (DATABASE.md §21).

### 4.10 Integration cards

- ERP, SSO, email: provider, non-secret config, enabled flag, secret kept as a reference (never returned by the API). **Test connection** records `last_checked_at` and the result.
- Until a real connector exists the card honestly says "Settings saved, connector not built yet" instead of showing "Connected". The mock's "Email delivery: Connected" is removed.

### 4.11 Data and backups

- Retention (months or days): activity log (minimum 12 months), scan reads, exports, plus the mock's other rows only where the code can really apply them (question 7).
- A **daily job** applies retention: expired export files and rows, scan-read partitions older than the limit are detached to `archive`, activity-log partitions are detached only past their limit. Hash-chain checks keep working because whole months are detached, never single rows.
- Shortening retention shows how much will be removed and needs a typed confirmation.
- **Export all company data**: a background job writes one zip of CSV per table (assets, locations, users without secrets, audits, history…) into the exports bucket, listed on the page with a one-time download for 7 days. Needs `settings.manage` and is logged.
- **Backups**: shows the database's real backup status where it can be read (last successful backup and size from a status table filled by the backup job). If none is configured it says "No backup job configured" instead of showing a made-up time.
- **Request a restore**: point in time, reason; creates a `restore_requests` row and an approval for a **second** Company Admin (two-person rule, as for wipes). The page tracks the status. The app does **not** run the restore itself.

## 5. Screens

Seven sections in the left menu, each loading from the database and showing Discard and Save changes:

1. **Company**: fields, logo upload with preview, colour with contrast check.
2. **Numbering**: table per kind: name, pattern, live example, next number, reset, branch rules.
3. **Audit rules**: the four rules, plus a link "Missing rules" and "Operations rules" that open those windows.
4. **Security**: three groups with the table in 4.6, and a lock-out warning.
5. **Notifications**: event × In app / Email / Handheld grid with recipient roles.
6. **Integrations**: three cards, API keys table with Create key window (two steps), webhooks table with Add webhook window, delivery list per webhook.
7. **Data and backups**: retention, exports list, export all, backup status, restore requests.

Plain wording as in the design, and keyboard and screen-reader support as in the other screens. The "Sample data" label is removed.

## 6. API

| Method and path | Purpose | Needs |
| --- | --- | --- |
| `GET /api/settings` | All sections with versions | settings.read |
| `PUT /api/settings/company`, `/security`, `/audit-rules`, `/retention` | Save one section | settings.manage |
| `POST /api/settings/logo` | Upload logo | settings.manage |
| `GET/PUT /api/settings/numbering`, `POST …/preview` | Rules, live example, branch rules | settings.read / manage |
| `GET/PUT /api/settings/notifications` | Event grid | settings.read / manage |
| `GET/POST /api/api-keys`, `POST /api/api-keys/:id/revoke` | Keys | integration.manage |
| `GET/POST/PUT/DELETE /api/webhooks`, `POST …/:id/test`, `GET …/:id/deliveries` | Webhooks | integration.manage |
| `GET/PUT /api/integrations/:kind`, `POST …/test` | Cards | integration.manage |
| `GET /api/settings/data`, `POST /api/settings/export-all`, `GET /api/settings/exports/:id/download` | Data and backups | settings.manage |
| `POST/GET /api/restore-requests`, `POST …/:id/approve`, `…/cancel` | Restore | backup.restore |
| `GET /api/v1/assets`, `/locations`, `/reports/:key`, `POST /api/v1/assets` | API-key routes | key scope |
| `GET /api/company` | Public-to-signed-in values the web needs (currency, date format, time zone, colour, logo) | any signed-in user |

## 7. Security

- Secrets (API keys, webhook secrets, integration secrets) never come back from any API after creation; logs and the history table store them redacted.
- Webhook delivery is the main outward risk: private-address block at save and delivery, no redirects followed, 1 MB response read limit, HTTPS only.
- API keys: hashed, prefix-only display, scoped, IP-limited, rate-limited, never able to reach `/api/*` user routes.
- Logo SVG is sanitised or rejected; CSV and PDF headers escape company text.
- The IP allowlist and session timeout have lock-out guards (4.6). Admins can still recover through the database; the runbook notes how.
- Security-rule changes are written to the activity log under category `settings` and appear in Activity.

## 8. Speed

- `GET /api/settings` is one company row plus small tables: under 100 ms.
- Rules read on hot paths (security rules, numbering) stay a single indexed read; session idle and IP checks use a 60-second in-memory copy per company, cleared on save.
- Webhook sending and retention run in the background job runner, not in requests.

## 9. Database changes (new migration 0040 onward)

- `companies`: `short_code` unique if empty today (or reuse `code`; question 3).
- `numbering_rules`: add check that pattern contains `{seq`; add `version`.
- `notification_rules`: seed missing events; add `module` and `label` columns (or a small catalogue table) so the grid shows real wording.
- `webhooks`: `paused_at`, `failure_since`; `api_keys`: nothing new; `integrations`: `last_check_ok`, `last_check_message`.
- `backup_status` (new, company-scoped) for the last backup job result; `data_exports` link from `exports` kind `company_export`.
- `settings_history`: add `version` to enable stale-save checks.
- Counter fix: set the asset rule's `next_value` above the highest existing `AST-` number.
- Private-address validator and HMAC helpers in code, not SQL.
- Update DATABASE.md §15–16 with each change.

## 10. Build order

1. Migration, `GET /api/settings`, `GET /api/company`; web loads real values; Company section with logo; web reads currency, date format, colour, logo.
2. Numbering: engine with new parts, asset IDs through the rule, preview, validation, branch rules; Numbering section.
3. Audit rules wired into audit code; Audit rules section.
4. Security rules: session idle, two-step mode, IP allowlist with guard, offline limit; Security section.
5. Notifications: catalogue, recipients, grid; In app obeyed with roles.
6. API keys and the small `/api/v1` read and create routes; Integrations section part 1.
7. Webhooks: validator, signing, delivery, retries, job, test button, delivery list.
8. Integration cards (save and test).
9. Retention job, export-all job, backup status, restore requests with approval.
10. Tests, docs, checks.

Each step ends with the API tests for it and a screenshot check at 1480 px.

## 11. Testing

- **Saving:** bad values refused with messages; stale version refused; history and activity rows written; a non-admin gets 403 on every write and, for Branch Manager, on read.
- **Obeyed:** each setting has a test that changes it and shows the behaviour change (e.g. lock after 3 attempts; PIN length 4 accepted; idle 5 minutes ends a session; reviewer note required above 3 %; pattern change changes the next transfer code).
- **Numbering:** concurrent creation gives unique numbers; next number cannot go below used; yearly reset; asset IDs follow the rule and continue above existing codes.
- **IP and session:** blocked address refused; saving a list without your own address refused.
- **API keys:** shown once, hash only stored, scope and expiry and IP enforced, revoked key refused at once, `last_used_at` updates.
- **Webhooks:** private and `http` URLs refused (including DNS to a private address), signature verifies with a test receiver, failures retry then pause, secrets never returned.
- **Data:** retention job removes only what is past the limit and leaves the activity-log chain valid (`check` job); export-all content matches table counts; restore needs a second admin and the same person cannot approve.
- **Web:** Playwright for every section at 1480 px (load, edit, save, discard, leave-warning), create-key and add-webhook windows, accessibility check.
- Cleanup: tests restore every setting they change and delete their keys and webhooks.

## 12. Questions (with recommendations)

| # | Question | Recommendation |
| --- | --- | --- |
| 1 | Is there a mail service or handheld push service to use? | Build the Email and Handheld columns as stored choices now, with "Not available yet" in the page; wire a sender later behind one setting. |
| 2 | Should asset IDs use the numbering rule now (changing how new assets are numbered)? | **Yes**, with the counter set above the current highest so no code repeats. Today's pattern `AST-{seq:6}` stays the same. |
| 3 | The company already has a `code` (ACME-UAE) but the design says "short code used in asset IDs" (EXT). | Add a separate short code used only if a pattern contains `{company}`; keep the long code as is. |
| 4 | The mock shows rules the database cannot hold (high-value assets every 7 days, mark missing after 2 audits, tolerance 98 %). Build them? | **Not now.** Build the four stored rules. Add the others later as real fields once you decide how they should behave. |
| 5 | ERP, SSO and email: which systems? | Keep the cards as saved settings with "connector not built yet". Pick systems before building any connector. |
| 6 | Single sign-on: needed this release? | **No.** The card stores the choice; a working SSO login is a separate piece of work. |
| 7 | Retention rows beyond activity, scans and exports (disposed assets 10 years, anonymise users after 1 year): apply? | Show only the three the code can apply. Disposed assets are never deleted; user anonymising is a later, careful job. |
| 8 | Backups: is there a real backup job whose status the app can read? | If not, show "No backup job configured" and keep restore as a recorded, two-admin approved request that your database team carries out. |
| 9 | Allowed IPs are risky. Keep with the lock-out guard? | **Yes**, with the guard and a documented recovery step. |
| 10 | Should branch managers be able to read Settings? | **No**: Company Admin only, as today. |

## 13. Built

Done: all seven sections read from and save to the database, with a version check (two people cannot overwrite each other), a history of changes in the page and in the activity log, unsaved-change warnings and Discard.
- **Company:** details, time zone, date format, brand colour, short code, logo upload (PNG or JPEG up to 1 MB). The currency locks once assets have values.
- **Numbering:** every kind of number follows its rule (pattern, next number that only goes up, yearly or monthly restart, branch rules) with a live example. Asset IDs, print batches, tagging jobs, audit plans and sessions, transfers, check-outs, maintenance, issues, disposals and write-offs all use it.
- **Audit rules:** default frequency, reviewer note above a missing share, action for assets found in another location, idle time, auto-close of missing cases. All are obeyed.
- **Security:** password length, lock-out, two-step scope, idle sign-out, handheld PIN length, badge sign-in, offline limit, and an allowed-address list that cannot lock out the person saving.
- **Notifications:** 17 real events, choose roles to tell in addition to the usual people.
- **Integrations:** API keys (shown once, scoped, expiring, address-limited, revocable) used on `/api/v1/assets`, `/locations`, `/reports/:key` and `POST /api/v1/assets`; signed webhooks with retries, pause after a day of failure, tests and delivery history; ERP, sign-on and email cards store settings only.
- **Data and backups:** retention with a count of what would move and a typed confirmation, a daily retention job, export of all company data (zip of CSV, secrets left out), backup status, and restore requests that need a second administrator.

Tests: `apps/api/tests/settings.test.ts` (12), `apps/web/tests/e2e/19-settings.spec.ts` (6), plus existing suites re-run. `npm run check:rls` passes (migration 0041 enables RLS on the shared events table).

Not covered, honestly:
- **No email and no handheld push.** The Email and Handheld choices are stored but nothing is sent; the page says so.
- **No single sign-on login, ERP or email connector.** The cards store settings; "Test" says the connector is not built.
- **Restore is not run by the app.** It records the request and the second administrator's approval; whoever runs the database carries it out.
- **No backup job exists**, so the page says so until one reports to `app.backup_status`.
- **SVG logos are refused** (they can carry scripts).
- **Company values are not yet applied everywhere in the web app:** currency, date format, colour and logo are saved and served at `/api/company`, but older pages still format with fixed defaults and the menu and sign-in page do not yet show the logo.
- API keys log writes only, not every read.
