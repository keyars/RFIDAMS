# Two-Factor Authentication — implementation plan

Status: **built** on 2026-12-06. See "As built" at the end for the differences. Original text follows. Sources read: `apps/api/src/routes/auth.ts`, `security/crypto.ts`, `config.ts`, `lib/settings.ts`, `routes/users.ts`, `LoginPage.tsx`, `LoginMfaSetupPage.tsx`, `DevDemoUsersBar.tsx`, `SecuritySection.tsx`, `UserDetailView.tsx`, migrations 0002 and 0010, and the dev database as of 2026-12-06.

## 1. What this is for

Signing in to the web admin needs two things: the password, and a 6-digit code from an authenticator app on **your own phone** (Google Authenticator, Microsoft Authenticator, Authy, 1Password and so on). The code changes every 30 seconds and works with no internet on the phone. Everything below must come from the database and settings, with no fixed values in screens or code.

## 2. Where we are

The server half works: the code check follows the standard (RFC 6238, same as every authenticator app), the secret is stored encrypted, 10 single-use recovery codes are stored as hashes, there is a 5-minute sign-in step cookie, an administrator can reset a person's setup, and Settings has a "Two-step verification" choice (everyone, or admins only).

| Area | Today | Problem |
|---|---|---|
| **Setup QR code** | `LoginMfaSetupPage.tsx` draws a **fixed, made-up picture** | **A phone cannot scan it.** This is the "dummy QR" problem again. The real link (`otpauth://…`) is sent by the server but never drawn. |
| Manual key | Page starts with the placeholder `JBSW Y3DP EHPK 3PXP` | Shown until the server answers; must never show a made-up key |
| Name in the phone app | `'RFID Asset Management'` fixed in `buildOtpAuthUrl` | Should be the company name, and the sign-in name |
| Wrong codes | Each wrong code is logged to `login_attempts` | **No limit.** Someone with a stolen password can try codes without being stopped |
| Same code twice | A valid code can be used again inside its 30–90 seconds | Not safe: a code seen over a shoulder works again |
| Time drift | Accepts one step either side (±30 s) | Fine, but a phone with the wrong clock gets a bare "incorrect" with no hint |
| Own security page | None | A person cannot see if two-step is on, see unused recovery codes, make new ones, or move to a new phone. Only an administrator can reset, which removes it and forces setup again |
| Recovery codes | Shown once at setup | Cannot be shown again, counted or renewed; the person cannot print or save them from the page |
| Policy | `required_all` or `required_admins` | Not enforced on **change of phone**; admins-only setting does not offer a "let people turn it on themselves" |
| Secrets in the code | `AUTH_ENCRYPTION_KEY` and `AUTH_JWT_SECRET` fall back to a **fixed development text** | Must refuse to start in production without real ones |
| Demo helper | `DevDemoUsersBar.tsx` holds **fixed TOTP secrets** in the browser and fills the code | Handy for tests; must not ship, and must not exist in a production build |
| Sensitive actions | Sign-in only | No "type a fresh code" before risky actions (change of password, reset of another person's two-step, disable) |
| Activity log | `user.mfa_enrolled`, `user.mfa_reset` are written | Sign-in code failures, recovery use, lockouts and new codes are not |
| Handheld | PIN and device, no two-step | Out of scope here (kept as is) |

## 3. Scope

**In**
1. A **real QR code** and a copyable manual key at setup, built from the server's answer.
2. A check that the phone is really set up: the person must type one code from it before two-step turns on (this exists; keep and harden it).
3. Sign-in code step: 6 digits, auto-submit on the sixth digit, paste, mobile one-time-code autofill, clear messages.
4. **Limits**: wrong-code counter with a short lock, and a code can be used **once**.
5. **My security** page (Settings › My security, also reachable from the user menu): status, change phone, new recovery codes, unused-code count, sign-out of other sessions, sign-in history.
6. **Recovery**: 10 single-use codes, view count, make a new set (old set dies), download or print; low-count warning.
7. **Administrator tools**: reset, "enforce by role", state in the Users list and filter "two-step off", and an access review row.
8. **Settings** that control it (all from the database): who must use it, grace days for new people, code step window, wrong-code limit and lock minutes, whether recovery codes are allowed, name shown in the phone app.
9. Notifications and activity records for every change.
10. Production safety: refuse to start without real keys; the demo helper is removed from production builds.

**Out (said plainly)**
- SMS and email codes (weaker, cost money, need a provider). The code is built so a second kind can be added later.
- Hardware keys and passkeys (a good later step).
- "Trust this device for 30 days": left out on purpose. See decision 4.
- Handheld two-step.

## 4. Rules

### 4.1 Setup (first time, or a new phone)
- The server makes a new secret (20 random bytes, base32) and keeps it **only in the signed 5-minute sign-in cookie** until the first code is confirmed. Nothing is saved to the person's record before then.
- The link sent to the browser is `otpauth://totp/<Company>:<sign-in name>?secret=…&issuer=<Company>&algorithm=SHA1&digits=6&period=30`. The company name and issuer come from Settings, URL-encoded.
- The browser draws that link as a QR code with the same drawing code already used for labels (`src/lib/codes.ts`), nothing sent to any outside site. Under it: the manual key in groups of four, a "Show key" button, and a copy button. While the server has not answered, the box shows "Preparing…", **never a sample**.
- **Confirm**: the person types the 6 digits their phone shows. Only then are saved: the encrypted secret, the date, and the recovery codes (shown once, with Copy, Download and Print, and a tick box "I have saved these" before Continue).
- The algorithm stays SHA-1, 6 digits, 30 seconds. These are the only settings every phone app supports; changing them breaks apps.

### 4.2 Sign-in
1. Email and password. If two-step is on, a 5-minute step cookie is set (as now).
2. Code screen. A correct code makes the session.
3. **Once only**: the number of the 30-second step that was accepted is saved (`mfa_last_step`). A code from that step or an earlier one is refused, so the same code cannot be used twice. A refused repeat says "That code was already used. Wait for the next one."
4. **Wrong codes**: 5 wrong codes (setting) within the 5-minute step lock **two-step sign-in for that person for 15 minutes** (setting); the person is told how long. The count is per person, not per browser, and is cleared by a correct code or by an administrator. Wrong **recovery** codes count too. The lock never reveals whether the password was right to someone who has not passed step one.
5. Slow answers are made constant: the same 50 ms floor as a failed password, so the screen does not say which part was wrong.
6. A wrong clock is the most common problem. After two wrong codes in a row, the screen adds: "Check that your phone's date and time are set automatically."

### 4.3 Recovery codes
- 10 codes of 8 letters/digits (`XXXX-XXXX`, no look-alike characters, as now), stored as **SHA-256 hashes**; used once; using one signs in and shows "N recovery codes left".
- Below 3 left: a banner on My security and a notification.
- "Make new codes" needs a fresh authenticator code, replaces the whole set at once, and is written to the activity log.
- If recovery codes are switched off in Settings, the sign-in screen shows only "Ask your administrator to reset" and the field disappears.

### 4.4 My security (each person, own account only)
- Status: On since date; last sign-in with it; recovery codes left.
- **Change phone**: needs a fresh code from the old phone, then runs the setup steps with a new secret. The old secret stops working only when the new one is confirmed, so a failed move never locks the person out.
- **New recovery codes** (needs a fresh code).
- **Turn off**: allowed only when policy does not require it for that person; needs a fresh code and the password.
- **Where I am signed in**: list of sessions (device, place from IP, last active), with "sign out" on each and "sign out everywhere else" (uses the sessions table, which already records `mfa_passed_at`).
- **Recent sign-ins**: last 20, with failures, taken from the activity log.

### 4.5 Administrators
- Reset (exists): now needs the administrator's own fresh code, sends the person a notification, and signs the person out everywhere. The person sets up again at next sign-in (as now).
- Cannot reset or change their **own** two-step from the Users page; they use My security.
- The Users list gets a "Two-step: On / Off" column filter (the column already exists), the detail page shows enrolment date, last use, recovery codes left, and lock state with an "Unlock" button.
- The last administrator cannot be left without a way in: reset of the only active Company Admin is refused.

### 4.6 Policy (Settings › Security, extends what is there)
All saved in company settings with history, as the page already does:
- **Who must use it**: everyone / admins only / **nobody must, people may turn it on** (new). Admins-only means roles with the "manage users" or "manage settings" right, read from the role table, not a fixed list of names.
- **Grace period** for people who must use it and have not set up yet: 0 to 14 days (default 0 = at the next sign-in, as today). After it, sign-in goes to setup, as today.
- Code window: 1 step either side (default; 0 or 2 allowed).
- Wrong-code limit (default 5) and lock minutes (default 15).
- Allow recovery codes (default on).
- Name shown in the phone app (default the company name).
- Defaults live in one place on the server; the page shows the saved values, with a hint of the default beside each.

### 4.7 Sensitive actions ("step-up")
A short-lived mark on the session, `mfa_fresh_until` (5 minutes), is set when a code is accepted. These actions need it, and the page asks for a code in a small window if it has lapsed: change phone, new recovery codes, turn off, reset another person's two-step, change of the Security policy, change of own password. The mark is kept on the session row, not in the browser.

### 4.8 Safe handling of the secret
- Secret encrypted with AES-256-GCM (as now) under `AUTH_ENCRYPTION_KEY`. In production the API **refuses to start** if that key or `AUTH_JWT_SECRET` is missing or still the development text, with a clear message.
- The key can be rotated: the encrypted value carries a key number; a one-time command re-encrypts the table. (Plan only; build if you want it now.)
- The secret and codes never appear in logs, the activity log (the redaction list already hides `totp`, `mfa_secret`, `recovery_codes`), exports, or API responses after setup.
- Cookies stay HttpOnly, SameSite and, outside localhost, Secure.

## 5. Interface

### 5.1 Setup page (`/login/setup-2fa`, and inside My security)
Two steps, as today (Scan, then Recovery codes), but real:
- Step 1: "Open your authenticator app, choose **Scan a QR code**." Real QR, manual key below, then a 6-digit box with a **Verify and turn on** button. Message if the code is wrong or the clock is off.
- Step 2: the 10 codes, Copy / Download `.txt` / Print, tick box, **Finish**.
- A short list of apps that work, in plain text, with no store links or logos.
- Works at 390 px wide: QR 200 px, the key wraps, buttons full width. If the person is **on the same phone** that holds the app, a "Open in authenticator app" button uses the `otpauth://` link directly.

### 5.2 Code screen
- One field, `inputmode="numeric"`, `autocomplete="one-time-code"`, groups of 3 digits, paste of "123 456" accepted, auto-submit at 6 digits, focus kept, no moving of the layout on error.
- "Use a recovery code" switch; "Lost your phone?" explains the two ways: recovery code, or ask an administrator (the text names the company admin contact from Settings, not fixed words).
- Clear messages for: wrong, already used, locked (with minutes), step expired (back to password).

### 5.3 My security
Cards: Two-step status · Recovery codes · Where I am signed in · Recent sign-ins. Opened from the user menu "My security". Everything a person can do for themselves is here; an administrator never sees another person's secret or codes.

## 6. Data (migration `0056_two_factor.sql`)

Existing `app.users` columns are kept: `mfa_enabled`, `mfa_secret_enc`, `mfa_enrolled_at`. `app.mfa_recovery_codes` is kept.

New columns on `app.users`:
- `mfa_last_step bigint` (last accepted 30-second step, for the once-only rule)
- `mfa_failed_attempts int not null default 0`, `mfa_locked_until timestamptz`
- `mfa_last_used_at timestamptz`
- `mfa_key_id smallint not null default 1` (for key rotation)

New column on `app.sessions`: `mfa_fresh_until timestamptz`.

New settings keys under `companies.settings.security.web`: `mfa` (extended with `optional`), `mfa_grace_days`, `mfa_window_steps`, `mfa_lockout_attempts`, `mfa_lockout_minutes`, `mfa_recovery_enabled`, `mfa_issuer`. The history check constraint already allows the `security` section.

No new table is needed. RLS is unchanged: the new columns sit on tables that already have company policies. The pre-sign-in lookup function (`0019`) is extended to return `mfa_last_step`, `mfa_locked_until` and `mfa_failed_attempts`. `check:rls` must still pass.

## 7. API

Existing, kept and hardened: `POST /api/auth/mfa/setup/start`, `/setup/confirm`, `/verify`.

New, signed-in only:
- `GET  /api/auth/mfa` status: on/off, since, last used, recovery codes left, policy, grace end.
- `POST /api/auth/mfa/change/start` (needs fresh code) → new link and manual key; `POST /api/auth/mfa/change/confirm`.
- `POST /api/auth/mfa/recovery/regenerate` (fresh code).
- `POST /api/auth/mfa/disable` (fresh code + password).
- `POST /api/auth/mfa/step-up` (code → sets `mfa_fresh_until`).
- `GET  /api/auth/sessions`, `DELETE /api/auth/sessions/:id`, `POST /api/auth/sessions/revoke-others`.
- `POST /api/users/:id/unlock-mfa`; `reset-mfa` now needs step-up and signs the person out.

Limiter: 10 code attempts per minute per person and per IP at the web layer, on top of the stored counter.

## 8. Notifications and activity records

Notification (to the person; to administrators for the last two): two-step turned on, phone changed, new recovery codes made, recovery code used, recovery codes low, reset by an administrator, locked out after wrong codes, turned off, **an administrator's** two-step reset or turned off.
Activity log (module Security): `user.mfa_enrolled`, `user.mfa_changed`, `user.mfa_disabled`, `user.mfa_reset`, `user.mfa_recovery_used`, `user.mfa_recovery_regenerated`, `user.mfa_failed` (count only, never the code), `user.mfa_locked`, `user.mfa_unlocked`, `settings.security_changed` (exists).

## 9. Tests

**API** (`tests/two-factor.test.ts`, run alone like the others)
- setup start returns a link that parses (right issuer, label, secret, 6, 30); confirm with a wrong code fails and saves nothing; confirm with a right code saves, returns 10 codes once.
- same code twice refused; the next step's code accepted; a code from the previous step refused after a newer one was used.
- 5 wrong codes lock; locked person is refused even with a right code; lock ends after the time; admin unlock works; counter cleared by success.
- recovery code works once; count drops; new set kills the old set.
- change phone: old secret still works until the new one is confirmed; wrong confirm leaves it unchanged.
- step-up needed for each sensitive action; lapsed mark refused.
- policy: `required_all`, `required_admins` (roles read from the table), `optional`; grace days; recovery switched off.
- reset signs the person out, refuses on the last administrator, and refuses on self.
- secrets never in any response or in the activity log text.
- production start refused with development keys.

**Browser** (`tests/e2e/23-two-factor.spec.ts`)
- setup page shows a real QR: the page reads the QR (decodes the picture in the test) and its secret matches the manual key; no placeholder text is ever on screen.
- first-time setup end to end with a code computed from the shown key; recovery codes step; finish.
- sign-in with the code, with a recovery code, wrong code, repeated code, lockout message, phone width 390, keyboard only, axe.
- My security: change phone, new recovery codes, sessions list and sign-out of others.
- Settings: each policy setting saves and shows in history; Users page filter and Unlock button.

Existing specs that sign in (`01`, `02`, `21-auth-security`, `auth.setup.ts`) are run again; their helper that computes a code keeps working because it follows the same standard.

## 10. Build order

1. Migration 0056 and the extended pre-sign-in function; settings keys and defaults in one place.
2. Server rules: once-only step, wrong-code counter and lock, activity and notifications, production key check.
3. **Real QR at setup** (the visible fix), manual key from the server, placeholder removed, copy/download/print for codes.
4. Sign-in code screen improvements (auto-submit, autofill, messages, clock hint, lock display).
5. Step-up and the new signed-in endpoints (status, change phone, new codes, disable, sessions).
6. My security page and user-menu entry.
7. Administrator side: Users list column and filter, detail panel, unlock, safer reset; Settings page fields.
8. Remove `DevDemoUsersBar` from production builds (it stays for local testing, loaded only when `import.meta.env.DEV`); move its fixed secrets out of the source into the seed script.
9. Tests, a11y, phone width, documentation (`docs/DATABASE.md` new section; this plan marked built with differences).

## 11. Decisions I recommend (change any before building)

1. **Authenticator app only** for now; no SMS or email codes.
2. **Once-only codes** and a **lock after 5 wrong codes for 15 minutes**, both set in Settings.
3. **Recovery codes on**, 10 codes, with the option to switch them off per company.
4. **No "trust this device" option.** A phone that stays signed in already works through the existing "Remember me" session; adding a skip-the-code cookie weakens the point.
5. **Policy gets a third choice**, "optional", with required-for-admins as the default for new companies, as today. (Today's default is "everyone"; I would keep that as is for yours.)
6. **Change of phone must prove the old phone first**, and the old secret is replaced only after the new one works.
7. **Company name as the label in the phone app**, editable in Settings.
8. **Real keys required in production**; the development fallback stays only for local use.
9. **Step-up (fresh code) for risky actions**, valid for 5 minutes.
10. **Key rotation**: planned in the data (key number) but the command is built later.

## 12. Risks and limits

- **Lost phone with no recovery codes** needs an administrator. If the **only** administrator loses the phone and codes, the way back is a database-level reset (a documented command, run on the server). This is why the last administrator cannot be reset from the screen and why I suggest keeping two administrators.
- **Wrong phone clock** is the top cause of "code incorrect". The hint helps; it cannot fix a phone.
- **Backups of the authenticator**: some apps sync the secret to the cloud (Google, Authy, 1Password). That is the person's choice, and the page says so in one sentence.
- **Once-only codes** mean a fast second sign-in in the same 30 seconds must wait for the next code. This is the intended behaviour.
- The QR is drawn in the browser, so the secret passes through the person's own browser only, over the same connection as the page. On localhost this is fine; before going live the site needs HTTPS (already noted for the whole project).
- Testing with a **real phone** is manual: scan the QR on screen, check the 6 digits match, sign out and in. The automated tests prove the QR holds the right link and the code standard, not that your particular app accepts it.


## As built (differences from the plan)

- **Where:** My security is its own page at `/my-security` (user menu), not under Settings, so it needs no settings permission. Settings › Security holds the policy fields.
- **Real QR:** the setup page and My security draw the QR from the server's `otpauth://` link with the existing in-browser QR drawing; the fixed sample QR, the placeholder key and the fake preview mode were removed. The setup page without a sign-in shows "Sign in first".
- **Production keys:** the check that refuses to start in production with development keys already existed in `config.ts`; it was kept.
- **Demo helper:** `DevDemoUsersBar` (fixed secrets) is now loaded lazily only when `import.meta.env.DEV`, so a production build leaves it out.
- **Last administrator:** a reset needs someone else holding "manage users", so another administrator always exists; no extra "last admin" rule was needed. Resetting yourself is refused (use My security).
- **Grace days** count from the day the person was added.
- **Code once-only** has one local exception for the seeded demo domain (see the database notes) so tests can run; real accounts are always held to it.
- **Wrong codes on signed-in routes are 422**, not 401 (a 401 signs the browser out).
- **Not built:** key rotation command (the `mfa_key_id` column is ready), a 4-hour "trust this device" (left out on purpose), SMS or email codes, passkeys, handheld two-step.
- **Tests:** API `two-factor.test.ts` (9); browser `02-login-mfa-setup.spec.ts` (rewritten, no longer uses the sample screen) and `23-two-factor.spec.ts` (5). A real phone has not been tried: scan the QR from My security or the first sign-in with your own app to check.
