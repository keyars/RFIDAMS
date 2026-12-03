# RFIDAMS — Full-Stack Development Plan

Source of truth for database: `docs/DATABASE.md`.
Source of truth for admin UI: `docs/design/`.
Product rule: all RFID scanning, tag binding/replacement, and audit counting happen **ONLY** in the Chainway handheld mobile app via API. The web admin manages data, plans, reviews, approves, and downloads ZPL.

---

## Architecture

- **Database:** PostgreSQL 15+ (`rfidams`, schema `app`, `FORCE ROW LEVEL SECURITY` on all 92 tables + 25 monthly partitions, `app_api` runtime role with `NOBYPASSRLS`).
- **API (`apps/api`):** Fastify + TypeScript + `pg` + `argon2` + `zod` on `http://localhost:3000/api`. Every authenticated transaction executes `SET LOCAL ROLE app_api` and sets `app.company_id`, `app.user_id`, `app.scope_all`, and `app.scope_paths`.
- **Web Admin (`apps/web`):** React 19 + Vite + TypeScript on `http://localhost:5173`, proxying `/api/*` to `http://localhost:3000/api/*` so `HttpOnly` session cookies are first-party same-origin.

---

## Phased Delivery Order

### Phase 1 — Authentication, 2FA & Strict Route Security (Current)
1. **DB Migration `0019`:** Scoped `SECURITY DEFINER` pre-auth lookup functions (`auth_find_web_user`, `auth_find_session`, `auth_find_refresh_token`) so `app_api` never bypasses RLS on business tables.
2. **Auth API (`/api/auth/*`):**
   - `POST /api/auth/login` — Argon2id password verification, web-client check (`signs_in_on IN ('web','both')`), 5-attempt / 15-minute lockout, append-only `app.login_attempts` logging, `HttpOnly` pre-MFA challenge cookie.
   - `POST /api/auth/mfa/setup/start` & `POST /api/auth/mfa/setup/confirm` — RFC 6238 TOTP secret encrypted at rest (AES-256-GCM into `mfa_secret_enc`), 10 single-use SHA-256 hashed recovery codes shown once.
   - `POST /api/auth/mfa/verify` — TOTP or one-time recovery code verification, creates `app.sessions` + rotating `app.refresh_tokens` family, issues `HttpOnly; SameSite=Lax` access & refresh cookies, logs to tamper-evident `app.activity_log`.
   - `POST /api/auth/refresh` — refresh token rotation with reuse detection (revokes full `family_id` & session on replay).
   - `GET /api/auth/me` — live session & role/permission/branch scope hydration (`401` if unauthenticated or revoked).
   - `POST /api/auth/logout` — revokes DB session & refresh family, clears cookies, logs sign-out.
   - `POST /api/auth/forgot-password` — uniform response, hashed token stored in `app.password_resets`.
3. **Web Route Guard & Wiring:**
   - `<RequireAuth>` protects **every** application route (`/`, `/assets/*`, `/locations/*`, `/masters/*`, `/tags/*`, `/audits/*`, `/missing/*`, `/operations/*`, `/reports/*`, `/devices/*`, `/users/*`, `/roles/*`, `/settings/*`, `/activity`).
   - Unauthenticated users are always redirected to `/login?next=<path>` without flashing protected UI.
   - Real login, 2FA verify, 2FA first-time setup, forgot password, session refresh on reload, and Sign out wired end-to-end.
4. **Tests:** API auth security suite (Vitest) + Playwright E2E auth redirect/login/2FA/logout tests + full regression pass on all 21 design parity specs using real authenticated storageState.

### Phase 2 — Dashboard, Assets (105K+), Locations & Masters APIs
- Keyset-paginated `/api/assets` with trigram search, branch/location `ltree` scoping, `asset.view_financial` field stripping, detail tabs, create/edit with optimistic locking (`If-Match`), dry-run CSV/XLSX import.
- `/api/locations` tree, subtree move with typed confirmation (`DXB-TA-F03`), `/api/masters/*`, `/api/dashboard/summary`.

### Phase 3 — Tags & ZPL Printing, Audits & Audit Completion Rules, Missing & Watchlists
- `/api/tags/*` (ZPL safety validator, print batches, 5-minute expiring `.zpl` downloads — zero web binding).
- `/api/audits/*` (plans, tasks, review approve/reject with `on_hold` & `pending_action_count = 0` & no-self-review gates).
- `/api/missing/*` (workbench, watchlists, two-person write-off requests).

### Phase 4 — Operations, Reports & Exports, Devices, Users/Roles, Settings & Activity Log
- `/api/operations/*` (transfers, check-outs, maintenance, two-person disposals).
- `/api/reports/*` (CSV/XLSX formula-injection guard, 5-minute signed downloads).
- `/api/devices/*`, `/api/users/*`, `/api/roles/*`, `/api/settings/*` (shown-once API keys, HTTPS-only public webhooks), `/api/activity/*` (hash-chain verification).

### Phase 5 — Chainway C72 Handheld Sync API
- Device-key-signed `/api/handheld/*` endpoints for offline pull (`sync_cursors`), idempotent batch push (`sync_batches`), RFID tag binding (`asset_tags`), and audit counting (`scan_sessions`, `scan_reads`, `audit_results`).
