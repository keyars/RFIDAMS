# Database — RFID Asset Management System

Complete database structure for the API service that serves the **web admin** and the **Chainway handheld app**. Both clients talk only to the API; neither ever connects to the database directly.

- **Engine:** PostgreSQL 15+ (Supabase-managed; Supabase is used for Postgres and private Storage only — Data API/GraphQL closed to client roles, Supabase Auth not used).
- **Source of truth:** this file. It extends and replaces the summary in `docs/02_DATA_MODEL.md`. If a screen needs a field that is not here, add it here first.
- **Scope rule:** all scanning, tag binding and audit counting are written by the handheld through the API. The web admin reads that data and manages masters, plans, approvals and settings.

---

## 0. Contents

1. Conventions
2. Extensions, schemas and database roles
3. Enum types
4. Organisation and locations
5. Masters (reference lists)
6. Assets
7. Tags, ZPL templates and printing
8. Audits and scanning
9. Missing assets and watchlists
10. Operations (moves, transfers, check-outs, maintenance, disposals, approvals)
11. Users, roles and sign-in
12. Handheld devices, enrolment and app releases
13. Sync (offline handheld)
14. Reports, exports, saved views and dashboard
15. Notifications
16. Settings, numbering, integrations and data
17. Activity log (tamper-evident)
18. Jobs and summaries
19. Relationships at a glance
20. Row-level security
21. Partitioning, retention and volumes
22. Seed data
23. Migration order

---

## 1. Conventions

### 1.1 Standard columns

Every **business table** (everything except `companies`, `permissions` and partition children) has these columns. They are not repeated in the tables below; tables marked **(std)** have them.

| Column | Type | Null | Default | Notes |
| --- | --- | --- | --- | --- |
| `id` | uuid | no | `gen_random_uuid()` | Primary key |
| `company_id` | uuid | no | — | FK `companies.id`. Tenant key. RLS on it |
| `created_at` | timestamptz | no | `now()` | UTC |
| `updated_at` | timestamptz | no | `now()` | Set by trigger `set_updated_at()` on every update |
| `created_by` | uuid | yes | — | FK `users.id`; null for system jobs |
| `updated_by` | uuid | yes | — | FK `users.id` |
| `version` | integer | no | `1` | +1 on every update (trigger). Used for optimistic locking (`If-Match`) and sync |

Tables marked **(std, soft)** also have:

| Column | Type | Null | Default | Notes |
| --- | --- | --- | --- | --- |
| `is_active` | boolean | no | `true` | Soft delete. Masters and assets in use are deactivated, never deleted |

Tables marked **(append-only)** have only `id`, `company_id`, `created_at` (or their own time column) and **no UPDATE/DELETE grant** for any runtime role.

### 1.2 Naming

- Tables: plural `snake_case`. Columns: `snake_case`. FKs: `<entity>_id`.
- Money: `numeric(18,2)` + `currency char(3)` (ISO 4217). Percentages: `numeric(5,2)`.
- Times: always `timestamptz` (UTC). Dates without time: `date`.
- Codes shown to users (asset code, TR-121, PB-2041): `text`, unique per company, generated from **numbering rules** (§16.2), never edited after creation.
- Location hierarchy: `ltree` path built from location IDs (short form) — e.g. `b1.l17.l230.l4410`.
- JSON columns are validated by the API with zod before write; the database adds `jsonb_typeof` checks where noted.
- Secrets are **never stored in plain text**: passwords and PINs → Argon2id hash; tokens, API keys, enrolment codes, invite codes → SHA-256 hash; MFA secrets → encrypted (`bytea`, envelope encryption with the KMS key).

### 1.3 Standard triggers

| Trigger | On | Does |
| --- | --- | --- |
| `set_updated_at()` | BEFORE UPDATE on (std) tables | `updated_at = now()`, `version = version + 1` |
| `deny_update_delete()` | BEFORE UPDATE/DELETE on (append-only) tables | Raises an error |
| `sync_asset_location_path()` | BEFORE INSERT/UPDATE OF `location_id` on `assets` | Copies `locations.path` into `assets.location_path` |
| `rewrite_location_paths()` | AFTER UPDATE OF `parent_id` on `locations` | Rewrites `path` for the subtree and `assets.location_path` in one transaction |
| `activity_chain_hash()` | BEFORE INSERT on `activity_log` | Sets `prev_hash` and `hash` (§17) |
| `approver_not_requester()` | BEFORE INSERT/UPDATE on `approvals` | Rejects a decision by the requester |

---

## 2. Extensions, schemas and database roles

**Extensions:** `pgcrypto` (UUIDs, hashing), `ltree` (location tree), `pg_trgm` (fuzzy search), `citext` (case-insensitive email/login), `btree_gist` (exclusion constraints).

**Schemas**

| Schema | Holds | Used by |
| --- | --- | --- |
| `app` | All tables in this file | API service, workers |
| `pgboss` | Job queue (pg-boss) | Workers only |
| `archive` | Detached old partitions (§21) | Maintenance only |

**Database roles**

| Role | Can | Cannot |
| --- | --- | --- |
| `app_api` | SELECT/INSERT/UPDATE/DELETE on `app` (subject to RLS); INSERT only on append-only tables | Bypass RLS, DDL, touch `pgboss` |
| `app_worker` | Same as `app_api` + `pgboss` | DDL |
| `app_migrator` | DDL (CI migrations only) | Used at runtime |
| `app_readonly` | SELECT on `app` (RLS applies) | Writes — for support/BI with a company set |
| `anon`, `authenticated` (Supabase) | **Nothing** in `app` | Everything |

All runtime roles have `FORCE ROW LEVEL SECURITY` applied (§20).

---

## 3. Enum types

Created as Postgres `ENUM` types in schema `app`. Lists that a company can edit are **not** enums — they live in `lookup_values` (§5.10).

| Enum | Values |
| --- | --- |
| `location_type` | department, building, floor, room, rack, shelf, cabinet, store, yard, other |
| `depreciation_method` | none, straight_line, declining_balance |
| `gl_account_type` | asset, accumulated_depreciation, depreciation_expense, disposal |
| `custom_field_type` | text, number, date, dropdown, boolean, file |
| `custom_field_scope` | category, sub_category |
| `tag_surface` | on_metal, label, hard_tag, cable_tie, laundry, high_temp, other |
| `tag_state` (asset) | not_tagged, printed, tagged, verified, voided |
| `asset_tag_state` | active, replaced, voided |
| `tag_bind_method` | batch_confirm, scan_to_bind, range_assign, guided_queue, write_in_field |
| `asset_event_type` | created, updated, moved, status_changed, custodian_changed, tag_bound, tag_replaced, tag_damaged_reported, audited_found, audited_missing, audited_misplaced, recovered, checked_out, checked_in, transfer_dispatched, transfer_received, maintenance, issue_reported, disposal_requested, disposed, written_off |
| `file_scan_status` | pending, clean, infected |
| `import_kind` | assets, locations, categories, sub_categories, manufacturers, models, vendors, employees, gl_accounts, cost_centres |
| `job_state` | queued, running, completed, failed, cancelled, expired |
| `print_batch_status` | queued, generating, ready, failed, voided |
| `print_item_state` | printed, applied, voided |
| `tagging_job_status` | open, in_progress, completed, cancelled |
| `audit_plan_type` | cycle_count, scheduled, full, spot |
| `audit_weighting` | none, value, category_risk |
| `audit_task_status` | not_started, in_progress, on_hold, to_review, approved, re_audit, cancelled |
| `scan_purpose` | audit, assign_tags, lookup, find, write_tag |
| `scan_session_status` | scanning, paused, finished, on_hold, submitted, approved, rejected, abandoned |
| `read_classification` | found, missing, unknown, not_assigned, misplaced, found_from_lost, location_tag |
| `audit_result` | found, missing, misplaced, unknown, found_from_lost |
| `audit_action` | none, confirmed_missing, linked_existing_asset, created_new_asset, marked_found, marked_misplaced, department_changed, flagged_to_return, reported, ignored |
| `missing_status` | missing, watching, recovered, write_off_requested, written_off |
| `recovery_method` | audit_scan, lookup_scan, watchlist_hit, transfer_receive, manual |
| `movement_source` | mobile_move, audit_move_here, transfer_receive, checkin, data_correction, import |
| `transfer_status` | requested, approved, dispatched, in_transit, received, partially_received, cancelled |
| `transfer_item_result` | pending, received, missing, extra, damaged |
| `checkout_status` | checked_out, returned, overdue, lost |
| `maintenance_target` | category, sub_category, asset |
| `maintenance_kind` | preventive, corrective, calibration, inspection, amc_visit |
| `disposal_method` | sale, scrap, donate, write_off, other, return_to_vendor |
| `disposal_status` | draft, pending_approval, approved, rejected, completed, cancelled |
| `approval_entity` | disposal, write_off, transfer, audit_session, restore_request, device_wipe |
| `approval_decision` | pending, approved, rejected, skipped |
| `issue_type` | damaged, wrong_location, label_missing, tag_damaged, other |
| `issue_status` | open, in_progress, resolved, dismissed |
| `user_status` | invited, active, locked, disabled |
| `sign_in_client` | web, handheld, both |
| `session_client` | web, handheld |
| `data_scope` | all_branches, own_branches, own_locations |
| `invite_status` | pending, accepted, expired, revoked |
| `device_status` | pending_approval, active, disabled, wiped |
| `enrol_code_status` | active, used, expired, cancelled |
| `release_status` | draft, rolling_out, paused, released, withdrawn |
| `sync_direction` | down, up |
| `sync_batch_status` | received, applied, partially_applied, rejected |
| `conflict_resolution` | server_wins, client_wins, merged, manual |
| `export_format` | xlsx, pdf, csv, json, zpl |
| `schedule_frequency` | daily, weekly, monthly, quarterly |
| `notification_channel` | email, in_app, handheld |
| `webhook_delivery_status` | pending, delivered, failed, given_up |
| `restore_status` | requested, approved, rejected, running, completed, failed |
| `id_kind` (numbering) | asset, transfer, print_batch, audit_plan, audit_session, disposal, checkout, maintenance, issue, tagging_job |

---

## 4. Organisation and locations

### 4.1 `companies`

One row per tenant. **No `company_id`**; RLS uses `id = app.company_id`.

| Column | Type | Null | Default | Notes |
| --- | --- | --- | --- | --- |
| id | uuid | no | `gen_random_uuid()` | PK |
| code | text | no | — | Unique, short tenant code |
| name | text | no | — | Legal/display name |
| logo_file_id | uuid | yes | — | FK `files.id` |
| address | jsonb | yes | — | `{line1, line2, city, region, postal_code, country}` |
| tax_number | text | yes | — | |
| base_currency | char(3) | no | — | ISO 4217 |
| fiscal_year_start_month | smallint | no | `1` | 1–12 |
| time_zone | text | no | — | IANA zone |
| date_format | text | no | `'DD MMM YYYY'` | |
| default_language | text | no | `'en'` | English only for now |
| settings | jsonb | no | `'{}'` | Validated document — see §16.1 |
| is_active | boolean | no | `true` | |
| created_at, updated_at | timestamptz | no | `now()` | |
| version | integer | no | `1` | |

### 4.2 `branches` (std, soft)

| Column | Type | Null | Default | Notes |
| --- | --- | --- | --- | --- |
| code | text | no | — | Unique (company_id, code) |
| name | text | no | — | e.g. Dubai HQ |
| address | jsonb | yes | — | |
| lat | numeric(9,6) | yes | — | |
| lng | numeric(9,6) | yes | — | |
| manager_user_id | uuid | yes | — | FK `users.id` |
| time_zone | text | yes | — | Null = company time zone |
| location_root_id | uuid | yes | — | FK `locations.id` — top of this branch's tree |

### 4.3 `location_level_names` (std)

Names for each depth of the tree ("Level names" window).

| Column | Type | Null | Default | Notes |
| --- | --- | --- | --- | --- |
| level | smallint | no | — | 1 = top under branch |
| name | text | no | — | e.g. Building, Floor, Room |

Unique (company_id, level).

### 4.4 `locations` (std, soft)

| Column | Type | Null | Default | Notes |
| --- | --- | --- | --- | --- |
| branch_id | uuid | no | — | FK `branches.id` |
| parent_id | uuid | yes | — | FK `locations.id`; null = branch root |
| path | ltree | no | — | Full path; maintained by trigger |
| depth | smallint | no | — | 1-based |
| code | text | no | — | e.g. DXB-TA-F03-ITS. Unique (company_id, code) |
| name | text | no | — | e.g. IT Store |
| type | location_type | no | `'room'` | |
| department_location_id | uuid | yes | — | FK `locations.id` (type department) when rooms belong to a department |
| location_tag_epc | text | yes | — | RFID tag on the door/cabinet. Unique (company_id, location_tag_epc) where not null |
| location_tag_qr | text | yes | — | QR on the location label. Unique where not null |
| custodian_employee_id | uuid | yes | — | FK `employees.id` |
| audit_frequency_days | integer | yes | — | Null = inherit from category/plan |
| next_audit_due | date | yes | — | Maintained by scheduler |
| last_audited_at | timestamptz | yes | — | |
| expected_asset_count | integer | no | `0` | Denormalised count of active assets whose home is here (and below for summaries, see §18). Drives "X of Y found" on the handheld |
| notes | text | yes | — | |

Indexes: `gist(path)`, `(company_id, parent_id)`, `(company_id, branch_id)`, trigram on `name`.

### 4.5 `cost_centres` (std, soft)

| Column | Type | Null | Default | Notes |
| --- | --- | --- | --- | --- |
| code | text | no | — | Unique (company_id, code) |
| name | text | no | — | |

---

## 5. Masters (reference lists)

All masters are **(std, soft)**: in-use rows can be deactivated, never deleted (FK `ON DELETE RESTRICT`).

### 5.1 `categories`

| Column | Type | Null | Default | Notes |
| --- | --- | --- | --- | --- |
| code | text | no | — | Unique (company_id, code) |
| name | text | no | — | |
| icon | text | yes | — | Icon key used by both apps |
| colour | text | yes | — | Hex, for charts |
| default_depreciation_method | depreciation_method | no | `'none'` | |
| default_useful_life_months | integer | yes | — | |
| default_salvage_pct | numeric(5,2) | yes | — | |
| default_gl_account_id | uuid | yes | — | FK `gl_accounts.id` |
| default_tag_type_id | uuid | yes | — | FK `tag_types.id` |
| default_audit_frequency_days | integer | yes | — | "Audit every" |
| risk_weight | smallint | yes | — | Used by audit weighting `category_risk` |
| sort_order | integer | no | `0` | |

### 5.2 `sub_categories`

| Column | Type | Null | Default | Notes |
| --- | --- | --- | --- | --- |
| category_id | uuid | no | — | FK `categories.id` |
| code | text | no | — | Unique (company_id, category_id, code) |
| name | text | no | — | e.g. Laptops |
| depreciation_method | depreciation_method | yes | — | Null = inherit from category |
| useful_life_months | integer | yes | — | Null = inherit |
| salvage_pct | numeric(5,2) | yes | — | Null = inherit |
| gl_account_id | uuid | yes | — | Null = inherit |
| tag_type_id | uuid | yes | — | Null = inherit |
| audit_frequency_days | integer | yes | — | Null = inherit |
| sort_order | integer | no | `0` | |

### 5.3 `manufacturers`

| Column | Type | Null | Default | Notes |
| --- | --- | --- | --- | --- |
| name | text | no | — | Unique (company_id, lower(name)) |
| country | char(2) | yes | — | ISO 3166-1 alpha-2 |
| website | text | yes | — | |
| support_contact | jsonb | yes | — | `{name, phone, email}` |

### 5.4 `models`

| Column | Type | Null | Default | Notes |
| --- | --- | --- | --- | --- |
| manufacturer_id | uuid | no | — | FK `manufacturers.id` |
| name | text | no | — | Unique (company_id, manufacturer_id, lower(name)) |
| category_id | uuid | yes | — | Suggested category |
| specs | jsonb | yes | — | Free key/values |

### 5.5 `vendors`

| Column | Type | Null | Default | Notes |
| --- | --- | --- | --- | --- |
| code | text | no | — | Unique (company_id, code) |
| name | text | no | — | |
| contact | jsonb | yes | — | `{person, phone, email, address}` |
| tax_number | text | yes | — | |
| payment_terms | text | yes | — | |
| is_service_provider | boolean | no | `false` | Shows in maintenance "Done by" |
| notes | text | yes | — | |

### 5.6 `gl_accounts`

| Column | Type | Null | Default | Notes |
| --- | --- | --- | --- | --- |
| code | text | no | — | Unique (company_id, code) |
| name | text | no | — | |
| type | gl_account_type | no | — | |
| external_ref | text | yes | — | ERP account ID |

### 5.7 `employees`

People who hold assets (custodians). Not the same as `users` (people who sign in); a user may link to an employee.

| Column | Type | Null | Default | Notes |
| --- | --- | --- | --- | --- |
| employee_code | text | no | — | Unique (company_id, employee_code), e.g. EMP-1044 |
| full_name | text | no | — | |
| department_location_id | uuid | yes | — | FK `locations.id` (type department) |
| branch_id | uuid | yes | — | FK `branches.id` |
| job_title | text | yes | — | |
| email | citext | yes | — | |
| phone | text | yes | — | |
| badge_value | text | yes | — | Barcode/QR/RFID on the badge. Unique (company_id, badge_value) where not null. Used for check-out and handheld badge sign-in |
| user_id | uuid | yes | — | FK `users.id` when the employee also signs in |
| left_on | date | yes | — | Leaving date (clearance) |

### 5.8 `custom_field_defs`

| Column | Type | Null | Default | Notes |
| --- | --- | --- | --- | --- |
| scope_type | custom_field_scope | no | — | |
| scope_id | uuid | no | — | `categories.id` or `sub_categories.id` |
| key | text | no | — | "Key (for import and API)"; `^[a-z][a-z0-9_]{1,40}$`. Unique (company_id, scope_type, scope_id, key) |
| label | text | no | — | "Label shown to users" |
| field_type | custom_field_type | no | — | |
| options | jsonb | yes | — | Dropdown options `[{value,label}]`; number `{min,max,decimals}` |
| is_mandatory | boolean | no | `false` | |
| show_on_mobile | boolean | no | `false` | "Show on handheld" |
| sort_order | integer | no | `0` | Drag order |

### 5.9 `tag_types`

| Column | Type | Null | Default | Notes |
| --- | --- | --- | --- | --- |
| code | text | no | — | Unique (company_id, code) |
| name | text | no | — | e.g. On-metal 50 × 20 mm |
| surface | tag_surface | no | — | |
| width_mm | numeric(6,2) | no | — | |
| height_mm | numeric(6,2) | no | — | |
| chip | text | yes | — | e.g. Impinj M781 |
| epc_bits | smallint | no | `96` | |
| user_memory_bits | smallint | yes | — | |
| supports_lock | boolean | no | `true` | |
| notes | text | yes | — | |

### 5.10 `lookup_values`

Company-editable short lists.

| Column | Type | Null | Default | Notes |
| --- | --- | --- | --- | --- |
| list_type | text | no | — | One of: condition, asset_status, disposal_reason, missing_reason, transfer_reason, move_reason, write_off_reason, issue_reason, maintenance_type |
| code | text | no | — | Unique (company_id, list_type, code) |
| label | text | no | — | |
| colour | text | yes | — | Badge colour |
| sort_order | integer | no | `0` | |
| is_system | boolean | no | `false` | System rows (e.g. asset_status `in_use`, `in_store`, `checked_out`, `under_repair`, `missing`, `disposed`) can be relabelled, not deleted |

---

## 6. Assets

### 6.1 `assets` (std, soft)

| Column | Type | Null | Default | Notes |
| --- | --- | --- | --- | --- |
| asset_code | text | no | — | From numbering rule; never edited. Unique (company_id, asset_code) |
| name | text | no | — | |
| description | text | yes | — | |
| category_id | uuid | no | — | FK `categories.id` |
| sub_category_id | uuid | yes | — | FK `sub_categories.id` |
| manufacturer_id | uuid | yes | — | FK |
| model_id | uuid | yes | — | FK |
| serial_number | text | yes | — | |
| branch_id | uuid | no | — | FK `branches.id` |
| location_id | uuid | no | — | **Home location**. FK `locations.id` |
| location_path | ltree | no | — | Copied from location (trigger); used by scope RLS |
| last_seen_location_id | uuid | yes | — | Where a handheld last read it (may differ from home = misplaced) |
| last_seen_at | timestamptz | yes | — | |
| last_seen_device_id | uuid | yes | — | FK `devices.id` |
| last_audited_at | timestamptz | yes | — | |
| custodian_employee_id | uuid | yes | — | FK `employees.id` |
| status | text | no | `'in_use'` | `lookup_values` asset_status code; check on system values |
| condition | text | yes | — | `lookup_values` condition code |
| tag_state | tag_state | no | `'not_tagged'` | |
| current_epc | text | yes | — | Mirror of the active `asset_tags.epc`. Unique (company_id, current_epc) where not null |
| barcode_value | text | no | — | Default = asset_code. Unique (company_id, barcode_value) |
| qr_value | text | yes | — | |
| vendor_id | uuid | yes | — | FK |
| po_number | text | yes | — | |
| invoice_number | text | yes | — | |
| invoice_file_id | uuid | yes | — | FK `files.id` |
| purchase_date | date | yes | — | |
| in_service_date | date | yes | — | Depreciation start |
| cost | numeric(18,2) | yes | — | Returned only with permission `asset.view_financial` |
| currency | char(3) | yes | — | Default company currency |
| gl_account_id | uuid | yes | — | FK |
| cost_centre_id | uuid | yes | — | FK |
| depreciation_method | depreciation_method | yes | — | Null = inherit |
| useful_life_months | integer | yes | — | |
| salvage_value | numeric(18,2) | yes | — | |
| book_value | numeric(18,2) | yes | — | Updated by depreciation run |
| warranty_start | date | yes | — | |
| warranty_end | date | yes | — | |
| amc_end | date | yes | — | |
| insurance_end | date | yes | — | |
| parent_asset_id | uuid | yes | — | FK `assets.id` — kits/components |
| custom | jsonb | no | `'{}'` | Values keyed by `custom_field_defs.key`; validated by API |
| missing_since | timestamptz | yes | — | Set when an approved audit marks it missing; cleared on recovery |
| import_batch_id | uuid | yes | — | FK `import_batches.id` |
| disposed_at | timestamptz | yes | — | |

Indexes:
- `(company_id, location_id)`, `(company_id, category_id, sub_category_id)`, `(company_id, status)`, `(company_id, location_id, tag_state)`
- `gist(location_path)`
- `gin (asset_code gin_trgm_ops)`, `gin (name gin_trgm_ops)`, `gin (serial_number gin_trgm_ops)`
- `(company_id, updated_at, id)` — keyset paging and sync
- `(company_id, custodian_employee_id)`, `(company_id, missing_since) where missing_since is not null`

### 6.2 `asset_photos` (std)

| Column | Type | Null | Default | Notes |
| --- | --- | --- | --- | --- |
| asset_id | uuid | no | — | FK `assets.id` ON DELETE CASCADE |
| file_id | uuid | no | — | FK `files.id` |
| caption | text | yes | — | |
| is_primary | boolean | no | `false` | One primary per asset (partial unique) |
| taken_on_device_id | uuid | yes | — | When added from the handheld |
| sort_order | integer | no | `0` | |

### 6.3 `asset_documents` (std)

| Column | Type | Null | Default | Notes |
| --- | --- | --- | --- | --- |
| asset_id | uuid | no | — | FK |
| file_id | uuid | no | — | FK |
| kind | text | no | — | invoice, warranty, manual, certificate, service_report, other |
| caption | text | yes | — | |
| valid_until | date | yes | — | For certificates/warranties |

### 6.4 `files` (std)

Metadata for every stored object (Supabase Storage, private buckets).

| Column | Type | Null | Default | Notes |
| --- | --- | --- | --- | --- |
| bucket | text | no | — | assets, documents, imports, exports, zpl, apk, logos |
| object_key | text | no | — | Unique (bucket, object_key); random, not user-supplied |
| original_name | text | yes | — | Sanitised |
| mime_type | text | no | — | Checked by magic bytes, not extension |
| size_bytes | bigint | no | — | |
| sha256 | char(64) | no | — | |
| scanned_status | file_scan_status | no | `'pending'` | Malware scan; only `clean` files are served |
| uploaded_by | uuid | yes | — | FK `users.id` |
| uploaded_device_id | uuid | yes | — | FK `devices.id` |
| expires_at | timestamptz | yes | — | Exports/ZPL: auto-delete after retention |

Files are served **only** through signed URLs that expire after 5 minutes; every download is written to `activity_log`.

### 6.5 `asset_history` (append-only, partitioned by month on `occurred_at`)

| Column | Type | Null | Default | Notes |
| --- | --- | --- | --- | --- |
| id | uuid | no | `gen_random_uuid()` | PK with `occurred_at` |
| company_id | uuid | no | — | |
| asset_id | uuid | no | — | |
| event_type | asset_event_type | no | — | |
| payload | jsonb | no | `'{}'` | `{before:{…}, after:{…}, ref:{type,id}}` |
| actor_user_id | uuid | yes | — | |
| device_id | uuid | yes | — | |
| scan_session_id | uuid | yes | — | When caused by a scan |
| occurred_at | timestamptz | no | `now()` | Client time for offline events (validated ±24 h window) |
| recorded_at | timestamptz | no | `now()` | Server time |

Index `(company_id, asset_id, occurred_at desc)`. Feeds the **Timeline** tab.

### 6.6 `asset_issues` (std)

Issues reported from the handheld ("Report an issue") or the web ("Report tag damaged").

| Column | Type | Null | Default | Notes |
| --- | --- | --- | --- | --- |
| issue_code | text | no | — | Numbering `issue` |
| asset_id | uuid | no | — | FK |
| type | issue_type | no | — | damaged, wrong_location, label_missing, tag_damaged, other |
| reason_code | text | yes | — | `lookup_values` issue_reason |
| note | text | yes | — | |
| photo_file_ids | uuid[] | no | `'{}'` | Max 3 |
| reported_by | uuid | no | — | FK `users.id` |
| reported_device_id | uuid | yes | — | |
| location_id | uuid | yes | — | Where it was reported |
| status | issue_status | no | `'open'` | |
| add_to_next_print_batch | boolean | no | `false` | For tag damage: queue a replacement label |
| resolved_by | uuid | yes | — | |
| resolved_at | timestamptz | yes | — | |
| resolution_note | text | yes | — | |
| client_ref | uuid | yes | — | Idempotency from the handheld. Unique (company_id, client_ref) where not null |

### 6.7 `import_batches` (std)

| Column | Type | Null | Default | Notes |
| --- | --- | --- | --- | --- |
| kind | import_kind | no | — | |
| file_id | uuid | no | — | Uploaded file |
| mapping | jsonb | no | — | Column → field mapping chosen in the wizard |
| options | jsonb | no | `'{}'` | e.g. `{update_existing: true, match_on: "asset_code"}` |
| status | job_state | no | `'queued'` | |
| total_rows | integer | no | `0` | |
| ok_rows | integer | no | `0` | |
| error_rows | integer | no | `0` | |
| error_file_id | uuid | yes | — | Row-level error report |
| job_id | uuid | yes | — | pg-boss job |
| finished_at | timestamptz | yes | — | |

---

## 7. Tags, ZPL templates and printing

### 7.1 `asset_tags` (std)

The binding between a physical RFID tag and an asset. Written **only** by the handheld (via API) — the web admin never binds a tag.

| Column | Type | Null | Default | Notes |
| --- | --- | --- | --- | --- |
| asset_id | uuid | no | — | FK `assets.id` |
| epc | text | no | — | Upper-case hex |
| tid | text | yes | — | Chip TID read during writing |
| state | asset_tag_state | no | `'active'` | active, replaced, voided |
| tag_type_id | uuid | yes | — | FK |
| bound_at | timestamptz | no | — | |
| bound_by | uuid | no | — | FK `users.id` |
| bound_device_id | uuid | no | — | FK `devices.id` |
| method | tag_bind_method | no | — | |
| scan_session_id | uuid | yes | — | Assign-tags session |
| print_batch_item_id | uuid | yes | — | When the label came from a print batch |
| locked | boolean | no | `false` | EPC locked after write |
| access_password_ref | text | yes | — | Reference to a secret in the secrets manager — never the password |
| ended_at | timestamptz | yes | — | When replaced/voided |
| end_reason | text | yes | — | e.g. damaged, lost, reprinted |
| replaced_by_tag_id | uuid | yes | — | FK `asset_tags.id` |

Constraints:
- **Unique (company_id, epc) where state = 'active'** → one tag cannot be on two assets.
- **Unique (company_id, asset_id) where state = 'active'** → one active tag per asset.
- Unique (company_id, tid) where state = 'active' and tid is not null.
- Index `(company_id, epc)` (all states, for unknown/history look-ups).

### 7.2 `zpl_templates` (std)

| Column | Type | Null | Default | Notes |
| --- | --- | --- | --- | --- |
| tag_type_id | uuid | no | — | FK |
| name | text | no | — | |
| version | integer | no | — | Unique (company_id, tag_type_id, version) |
| body | text | no | — | ZPL with placeholders (`{{asset_name}}`, `{{asset_code}}`, `{{barcode_value}}`, `{{qr_value}}`, `{{epc}}`, `{{location}}`) |
| placeholders | text[] | no | `'{}'` | Placeholders used (parsed on save) |
| dpi | smallint | no | — | 203, 300, 600 |
| label_width_dots | integer | no | — | |
| label_height_dots | integer | no | — | |
| encodes_epc | boolean | no | `false` | Template contains `^RFW` and writes EPC at print |
| is_current | boolean | no | `false` | One current per tag type (partial unique) |
| safety_check | jsonb | no | — | Results of the 5 safety checks at save time |
| is_example | boolean | no | `false` | True for the starter templates until Keyar's formats are loaded |
| approved_by | uuid | yes | — | |
| approved_at | timestamptz | yes | — | |
| notes | text | yes | — | |

Versions are never edited after save — "Save as vN" inserts a new row.

### 7.3 `print_batches` (std)

| Column | Type | Null | Default | Notes |
| --- | --- | --- | --- | --- |
| batch_code | text | no | — | e.g. PB-2041 (numbering `print_batch`) |
| template_id | uuid | no | — | FK `zpl_templates.id` |
| template_version | integer | no | — | Copied at generation |
| tag_type_id | uuid | no | — | |
| filter | jsonb | no | — | The asset selection used ("Choose assets") |
| sort_order | text | no | `'walk'` | walk (room, then category) or asset_code |
| labels_per_file | integer | no | `500` | |
| asset_count | integer | no | `0` | |
| applied_count | integer | no | `0` | Confirmed on the handheld |
| status | print_batch_status | no | `'queued'` | |
| file_ids | uuid[] | no | `'{}'` | Generated .zpl files |
| job_id | uuid | yes | — | |
| tagging_job_id | uuid | yes | — | Created with the batch |
| voided_reason | text | yes | — | |

### 7.4 `print_batch_items` (std)

| Column | Type | Null | Default | Notes |
| --- | --- | --- | --- | --- |
| print_batch_id | uuid | no | — | FK ON DELETE CASCADE |
| asset_id | uuid | no | — | FK |
| sequence | integer | no | — | Print order. Unique (print_batch_id, sequence) |
| epc_planned | text | yes | — | When the template encodes EPC |
| state | print_item_state | no | `'printed'` | `applied` only after a handheld binds it |
| applied_at | timestamptz | yes | — | |
| reprint_of_item_id | uuid | yes | — | |

### 7.5 `tagging_jobs` (std)

Work for the handheld "Assign tags" purpose.

| Column | Type | Null | Default | Notes |
| --- | --- | --- | --- | --- |
| job_code | text | no | — | Numbering `tagging_job` |
| print_batch_id | uuid | yes | — | |
| filter | jsonb | yes | — | When not from a batch |
| location_id | uuid | yes | — | Main location |
| method | tag_bind_method | no | `'guided_queue'` | |
| target_count | integer | no | `0` | "120 assets need a tag" |
| done_count | integer | no | `0` | |
| skipped_count | integer | no | `0` | |
| problem_count | integer | no | `0` | Tag already used, write failed |
| assigned_user_id | uuid | yes | — | |
| assigned_device_id | uuid | yes | — | |
| due_date | date | yes | — | |
| status | tagging_job_status | no | `'open'` | |

### 7.6 `epc_sequences` (std)

Only if EPCs are generated by the system (open decision O8).

| Column | Type | Null | Default | Notes |
| --- | --- | --- | --- | --- |
| scheme | text | no | — | e.g. `company_prefix_serial` |
| prefix_hex | text | no | — | |
| next_serial | bigint | no | `1` | Incremented with `UPDATE … RETURNING` in the binding transaction |

---

## 8. Audits and scanning

The handheld creates one **scan session** each time a user starts a purpose (Audit or Assign tags) at a location. The ring "X of Y found", the status tabs and the lists are all built from these tables.

**Audit completion rule:** after Finish audit the handheld shows the final audit report. Every Missing item must be confirmed and every Unknown, Misplaced and Found-from-lost item resolved (`pending_action_count = 0`), and the user must confirm the report. Until then the session and its task are `on_hold`, not completed.

### 8.1 `audit_plans` (std, soft)

| Column | Type | Null | Default | Notes |
| --- | --- | --- | --- | --- |
| plan_code | text | no | — | Numbering `audit_plan` |
| name | text | no | — | |
| type | audit_plan_type | no | — | cycle_count, scheduled, full, spot |
| location_scope | ltree[] | no | — | Locations included (subtrees) |
| category_scope | uuid[] | no | `'{}'` | Empty = all categories |
| cover_every_days | integer | yes | — | "Cover every location every" |
| weighting | audit_weighting | no | `'none'` | |
| working_days | smallint[] | no | `'{1,2,3,4,5}'` | ISO weekday numbers |
| split_large_locations | boolean | no | `false` | |
| split_threshold | integer | yes | — | Assets per task when splitting |
| requires_approval | boolean | no | `true` | Submitted sessions go to "To review" |
| tolerance_pct | numeric(5,2) | yes | — | Auto-approve when missing % ≤ tolerance |
| freeze_moves | boolean | no | `false` | Block moves in scope during the audit |
| default_assignee_user_id | uuid | yes | — | |
| default_assignee_team | text | yes | — | |
| starts_on | date | no | — | |
| ends_on | date | yes | — | |

> Blind audits are **not used** (handheld decision D8 — always show the expected count).

### 8.2 `audit_tasks` (std)

One task = one location to audit by a due date. Shown in web **Audits › Today / Calendar** and handheld **Tasks / Calendar**.

| Column | Type | Null | Default | Notes |
| --- | --- | --- | --- | --- |
| plan_id | uuid | yes | — | Null for ad-hoc audits started on the handheld |
| location_id | uuid | no | — | FK |
| location_path | ltree | no | — | For scope RLS |
| due_date | date | no | — | |
| assigned_user_id | uuid | yes | — | |
| assigned_team | text | yes | — | |
| assigned_device_id | uuid | yes | — | "Handheld (optional)" |
| expected_count | integer | no | `0` | Snapshot when the task is created/refreshed |
| status | audit_task_status | no | `'not_started'` | not_started → in_progress → on_hold (report not confirmed) → to_review → approved / re_audit |
| latest_session_id | uuid | yes | — | FK `scan_sessions.id` |
| progress_pct | numeric(5,2) | no | `0` | Updated from the live session |
| started_at | timestamptz | yes | — | |
| submitted_at | timestamptz | yes | — | |
| approved_at | timestamptz | yes | — | |
| re_audit_of_task_id | uuid | yes | — | |

Indexes: `(company_id, due_date, status)`, `(company_id, assigned_user_id, status)`, `gist(location_path)`.

### 8.3 `scan_sessions` (std)

One row per run on a handheld: Audit or Assign tags (plus look-up/find for history).

| Column | Type | Null | Default | Notes |
| --- | --- | --- | --- | --- |
| session_code | text | no | — | Numbering `audit_session` |
| purpose | scan_purpose | no | — | audit, assign_tags, lookup, find, write_tag |
| audit_task_id | uuid | yes | — | When started from a task |
| tagging_job_id | uuid | yes | — | When purpose = assign_tags |
| location_id | uuid | no | — | Chosen in step 2 ("Where?") |
| location_path | ltree | no | — | |
| location_chosen_by | text | no | `'list'` | list, search, location_tag_scan |
| started_by | uuid | no | — | FK `users.id` |
| device_id | uuid | no | — | FK `devices.id` |
| rfid_power_dbm | smallint | yes | — | 5–30 |
| read_mode | text | no | `'continuous'` | continuous, single |
| status | scan_session_status | no | `'scanning'` | An audit stays `on_hold` until its final report is confirmed; only then `submitted` |
| started_at | timestamptz | no | — | Client time |
| finished_at | timestamptz | yes | — | "Finish audit" |
| submitted_at | timestamptz | yes | — | "Submit audit" |
| duration_seconds | integer | yes | — | Active time, pauses excluded |
| expected_count | integer | no | `0` | **Y** in "X / Y found" — snapshot at start |
| found_count | integer | no | `0` | **X** |
| missing_count | integer | no | `0` | |
| unknown_count | integer | no | `0` | |
| not_assigned_count | integer | no | `0` | Printed/known tags not linked to an asset |
| misplaced_count | integer | no | `0` | |
| found_from_lost_count | integer | no | `0` | |
| location_tag_count | integer | no | `0` | |
| tags_read_count | integer | no | `0` | Unique EPCs |
| total_reads | integer | no | `0` | All reads |
| assigned_count | integer | no | `0` | Assign tags: done |
| skipped_count | integer | no | `0` | Assign tags |
| problem_count | integer | no | `0` | Assign tags |
| found_pct | numeric(5,2) | no | `0` | found / expected × 100 (the % in the ring) |
| pending_action_count | integer | no | `0` | Items still needing a decision (unconfirmed missing, unassigned unknown, unresolved misplaced/from-lost). Must be 0 to submit |
| report_generated_at | timestamptz | yes | — | When the final audit report was produced |
| report_confirmed_by | uuid | yes | — | User who ticked "I confirm this report is correct" |
| report_confirmed_at | timestamptz | yes | — | Submit time; null while on hold |
| report_file_id | uuid | yes | — | PDF of the final report |
| reviewer_note | text | yes | — | "Note for the reviewer" |
| signature_file_id | uuid | yes | — | Optional |
| reviewed_by | uuid | yes | — | |
| reviewed_at | timestamptz | yes | — | |
| review_comment | text | yes | — | |
| client_session_id | uuid | no | — | Created on the handheld; idempotency. Unique (company_id, client_session_id) |
| app_version | text | yes | — | |

Indexes: `(company_id, location_id, started_at desc)`, `(company_id, status)`, `(company_id, device_id, started_at desc)`, `gist(location_path)`.

### 8.4 `scan_reads` (append-only, partitioned by month on `first_seen_at`)

One row per unique tag per session (the handheld de-duplicates and sends counts).

| Column | Type | Null | Default | Notes |
| --- | --- | --- | --- | --- |
| id | uuid | no | `gen_random_uuid()` | |
| company_id | uuid | no | — | |
| session_id | uuid | no | — | FK `scan_sessions.id` |
| epc | text | no | — | |
| tid | text | yes | — | |
| barcode_value | text | yes | — | When read by barcode/QR |
| asset_id | uuid | yes | — | Resolved on the server |
| location_tag_id | uuid | yes | — | `locations.id` when it is a location tag |
| classification | read_classification | no | — | found, unknown, not_assigned, misplaced, found_from_lost, location_tag |
| rssi_best | smallint | yes | — | dBm |
| read_count | integer | no | `1` | "×41" |
| antenna | smallint | yes | — | |
| first_seen_at | timestamptz | no | — | |
| last_seen_at | timestamptz | no | — | |
| device_id | uuid | no | — | |

Unique (session_id, epc). Indexes `(company_id, epc)`, `(session_id, classification)`.

### 8.5 `audit_results` (std)

One row per **expected** asset (found or missing) plus each extra (misplaced, found from lost, unknown) when a session is submitted. This is what the web **Audit result** page and the handheld status tabs show.

| Column | Type | Null | Default | Notes |
| --- | --- | --- | --- | --- |
| session_id | uuid | no | — | FK |
| asset_id | uuid | yes | — | Null for unknown tags |
| epc | text | yes | — | |
| result | audit_result | no | — | found, missing, misplaced, unknown, found_from_lost |
| home_location_id | uuid | yes | — | For misplaced: where it belongs |
| action_taken | audit_action | no | `'none'` | Missing → confirmed_missing · Unknown → linked_existing_asset / created_new_asset · From lost → marked_found / marked_misplaced · Misplaced → department_changed / flagged_to_return |
| action_location_id | uuid | yes | — | Department chosen for the action (defaults to the location being scanned) |
| linked_asset_id | uuid | yes | — | Asset the unknown tag was assigned to (existing or newly created) |
| action_by | uuid | yes | — | |
| action_at | timestamptz | yes | — | |
| book_value | numeric(18,2) | yes | — | Snapshot for "Value missing" |
| approved | boolean | yes | — | Set by reviewer |

Unique (session_id, asset_id) where asset_id not null; unique (session_id, epc) where asset_id is null.

### 8.6 `unknown_tags` (std)

Tags read anywhere that are not in the register, collected for review ("sent for review").

| Column | Type | Null | Default | Notes |
| --- | --- | --- | --- | --- |
| epc | text | no | — | Unique (company_id, epc) |
| tid | text | yes | — | |
| first_seen_at | timestamptz | no | — | |
| last_seen_at | timestamptz | no | — | |
| last_location_id | uuid | yes | — | |
| seen_count | integer | no | `1` | |
| status | text | no | `'open'` | open, bound, ignored, foreign |
| bound_asset_id | uuid | yes | — | When bound from the handheld |
| reported_by | uuid | yes | — | |
| note | text | yes | — | |

---

## 9. Missing assets and watchlists

### 9.1 `missing_cases` (std)

One open case per missing asset; powers the web **Missing › Workbench / Recovered / Write-offs**.

| Column | Type | Null | Default | Notes |
| --- | --- | --- | --- | --- |
| asset_id | uuid | no | — | Unique (company_id, asset_id) where status in (missing, watching, write_off_requested) |
| opened_by_session_id | uuid | yes | — | Audit session that reported it |
| last_seen_at | timestamptz | yes | — | |
| last_seen_location_id | uuid | yes | — | |
| missing_since | timestamptz | no | — | |
| reason_code | text | yes | — | `lookup_values` missing_reason |
| book_value | numeric(18,2) | yes | — | Snapshot |
| status | missing_status | no | `'missing'` | |
| recovered_at | timestamptz | yes | — | Set automatically when any handheld reads it |
| recovered_location_id | uuid | yes | — | "Found at" |
| recovered_method | recovery_method | yes | — | "How" |
| recovered_by | uuid | yes | — | |
| recovered_device_id | uuid | yes | — | |
| disposal_id | uuid | yes | — | Write-off request |
| previous_status | text | yes | — | Asset status before it went missing; restored on recovery |
| reaudit_task_id | uuid | yes | — | Audit task planned by "Re-audit location" |
| recovery_note | text | yes | — | Required for a manual "Mark recovered" |

Index `(company_id, status, missing_since)`, plus recovered date and disposal indexes.

The status `watching` is no longer stored: "On watchlist" is worked out from the watchlists. The `missing` asset status is set only by approved audits and cleared only by a read, a manual recovery or a write-off.

### 9.2 `watchlists` (std, soft)

| Column | Type | Null | Default | Notes |
| --- | --- | --- | --- | --- |
| name | text | no | — | |
| mode | text | no | — | `assets` (fixed list) or `filter` ("updates itself") |
| asset_ids | uuid[] | no | `'{}'` | When mode = assets |
| filter | jsonb | yes | — | When mode = filter |
| push_branch_ids | uuid[] | no | `'{}'` | "Push to handhelds in" (empty = all in scope) |
| stop_after | date | yes | — | "Stop watching after" |
| alert_user_ids | uuid[] | no | `'{}'` | "Alert when found" |
| alert_channels | notification_channel[] | no | `'{in_app}'` | |
| alert_branch_manager | boolean | no | `false` | Also alert the Branch Managers of the asset's branch |

`filter` keys (all optional): `branchIds`, `locationIds`, `categoryIds`, `subCategoryIds`, `manufacturerIds`, `minBookValue`, `maxBookValue`, `minDaysMissing`, `custom`. The SQL function `app.watchlist_has_asset(watchlist, asset)` is the single definition of membership; filter lists match open missing cases only.

### 9.3 `watchlist_hits` (append-only)

| Column | Type | Null | Default | Notes |
| --- | --- | --- | --- | --- |
| id, company_id | uuid | no | — | |
| watchlist_id | uuid | no | — | |
| asset_id | uuid | no | — | |
| seen_location_id | uuid | yes | — | |
| device_id | uuid | no | — | |
| user_id | uuid | yes | — | |
| rssi | smallint | yes | — | |
| seen_at | timestamptz | no | — | |
| session_id | uuid | yes | — | Scan session, when read during one |
| source | text | no | `'lookup'` | audit, tagging, move, find, lookup |
| marked_recovered | boolean | no | `false` | This read recovered the asset |

Index `(company_id, seen_at desc)` for the live "Watchlist hits" panel.

---

## 10. Operations

### 10.1 `movements` (append-only)

| Column | Type | Null | Default | Notes |
| --- | --- | --- | --- | --- |
| id, company_id | uuid | no | — | |
| asset_id | uuid | no | — | |
| from_location_id | uuid | yes | — | |
| to_location_id | uuid | no | — | |
| reason_code | text | yes | — | `lookup_values` move_reason |
| source | movement_source | no | — | |
| ref_id | uuid | yes | — | Session/transfer/check-in that caused it |
| actor_user_id | uuid | yes | — | |
| device_id | uuid | yes | — | |
| occurred_at | timestamptz | no | — | |

### 10.2 `transfers` (std)

| Column | Type | Null | Default | Notes |
| --- | --- | --- | --- | --- |
| transfer_code | text | no | — | e.g. TR-121 |
| from_branch_id | uuid | no | — | |
| from_location_id | uuid | yes | — | |
| to_branch_id | uuid | no | — | |
| to_location_id | uuid | yes | — | |
| reason_code | text | yes | — | `lookup_values` transfer_reason |
| needed_by | date | yes | — | |
| selection_mode | text | no | `'register'` | `register` (picked) or `on_handheld` ("Decide when scanning out") |
| status | transfer_status | no | `'requested'` | |
| requested_by | uuid | no | — | |
| approved_by | uuid | yes | — | |
| approved_at | timestamptz | yes | — | |
| dispatched_by | uuid | yes | — | |
| dispatched_at | timestamptz | yes | — | Scan out on handheld |
| dispatch_session_id | uuid | yes | — | |
| received_by | uuid | yes | — | |
| received_at | timestamptz | yes | — | Scan in on handheld |
| receive_session_id | uuid | yes | — | |
| item_count | integer | no | `0` | |
| discrepancy_count | integer | no | `0` | |
| delivery_note_file_id | uuid | yes | — | |
| notes | text | yes | — | |
| carrier_note, closed_reason | text | yes | — | Closed reason: why cancelled or rejected |
| client_ref | uuid | yes | — | Unique per company: a repeated upload creates nothing new |
| dispatch_device_id, receive_device_id | uuid | yes | — | A repeated scan from the same handheld is accepted once |

The sending and receiving branch must differ.

### 10.3 `transfer_items` (std)

| Column | Type | Null | Default | Notes |
| --- | --- | --- | --- | --- |
| transfer_id | uuid | no | — | FK ON DELETE CASCADE |
| asset_id | uuid | no | — | Unique (transfer_id, asset_id) |
| dispatched | boolean | no | `false` | |
| dispatched_at | timestamptz | yes | — | |
| received | boolean | no | `false` | |
| received_at | timestamptz | yes | — | |
| result | transfer_item_result | no | `'pending'` | |
| resolution_note | text | yes | — | "Resolve discrepancy" |
| is_open | boolean | no | `false` | The line holds its asset while true |
| previous_status | text | yes | — | Restored when the asset arrives or the transfer is cancelled |
| resolution | text | yes | — | found_at_destination, returned_to_sender, declared_missing |
| resolved_by, resolved_at | uuid, timestamptz | yes | — | |

### 10.4 `checkouts` (std)

| Column | Type | Null | Default | Notes |
| --- | --- | --- | --- | --- |
| checkout_code | text | no | — | |
| asset_id | uuid | no | — | One open check-out per asset (partial unique where status = checked_out) |
| employee_id | uuid | no | — | |
| checked_out_at | timestamptz | no | — | |
| checked_out_by | uuid | no | — | User on the handheld |
| checked_out_device_id | uuid | yes | — | |
| due_at | timestamptz | yes | — | |
| checked_in_at | timestamptz | yes | — | |
| checked_in_by | uuid | yes | — | |
| checkin_condition | text | yes | — | |
| signature_file_id | uuid | yes | — | |
| status | checkout_status | no | `'checked_out'` | "Overdue" and "Due soon" are worked out from `due_at`, never stored |
| notes | text | yes | — | |
| previous_status, previous_custodian_id | text, uuid | yes | — | Restored at check-in |
| client_ref | uuid | yes | — | Unique per (company, client_ref, asset) |
| close_method | text | yes | — | scan, without_scan, written_off, disposed |
| close_note | text | yes | — | |
| reminded_at | timestamptz | yes | — | |

### 10.5 `employee_clearances` (std)

"Employee clearance" window — assets still held by a leaving employee.

| Column | Type | Null | Default | Notes |
| --- | --- | --- | --- | --- |
| employee_id | uuid | no | — | |
| requested_by | uuid | no | — | |
| leaving_on | date | yes | — | |
| open_checkout_count | integer | no | `0` | |
| custodian_asset_count | integer | no | `0` | |
| status | text | no | `'open'` | open, cleared, cancelled |
| cleared_at | timestamptz | yes | — | |
| cleared_by | uuid | yes | — | |
| reminded_at | timestamptz | yes | — | |

One open clearance per employee.

### 10.6 `maintenance_schedules` (std, soft)

| Column | Type | Null | Default | Notes |
| --- | --- | --- | --- | --- |
| target_type | maintenance_target | no | — | "Applies to" |
| target_id | uuid | no | — | category / sub-category / asset |
| kind | maintenance_kind | no | `'preventive'` | "Type" |
| every_days | integer | no | — | "Every" |
| vendor_id | uuid | yes | — | "Done by" |
| certificate_required | boolean | no | `false` | |
| remind_days_before | integer | yes | `14` | "Remind the location custodian 14 days before" |
| next_due_date | date | no | — | Earliest of the per-asset dates in `maintenance_due` |
| last_done_date | date | yes | — | |

#### `maintenance_due` (std)

One row per schedule and asset: `schedule_id`, `asset_id`, `next_due_date`, `last_done_date`, `reminded_for` (the due date already reminded). Unique (schedule_id, asset_id). Kept in step by `app.sync_maintenance_due(schedule_id)` and by triggers on `assets`.

#### `service_contracts` (std)

`vendor_id`, `name`, `starts_on`, `ends_on` (required), `value`, `currency`, `note`, `is_active`.

### 10.7 `maintenance_logs` (std)

| Column | Type | Null | Default | Notes |
| --- | --- | --- | --- | --- |
| asset_id | uuid | no | — | |
| schedule_id | uuid | yes | — | |
| kind | maintenance_kind | no | — | |
| state | text | no | `'done'` | open (asset is away), done, cancelled |
| sent_on | date | yes | — | |
| previous_status | text | yes | — | Restored when the service is recorded or the visit cancelled |
| performed_on | date | yes | — | "Service date"; required when state is done |
| vendor_id | uuid | yes | — | "Done by" |
| cost | numeric(18,2) | yes | — | |
| currency | char(3) | yes | — | |
| what_was_done | text | yes | — | |
| asset_status_after | text | yes | — | "Asset stays In use" |
| report_file_id | uuid | yes | — | "Attach service report" |
| certificate_file_id | uuid | yes | — | Required when the schedule asks for a certificate |

### 10.8 `disposals` (std)

Also used for **write-offs** of missing assets (method = write_off).

| Column | Type | Null | Default | Notes |
| --- | --- | --- | --- | --- |
| disposal_code | text | no | — | |
| asset_ids | uuid[] | no | — | One request can cover several assets |
| method | disposal_method | no | — | |
| reason_code | text | no | — | `lookup_values` disposal_reason / write_off_reason |
| evidence_note | text | yes | — | "Evidence and notes" |
| evidence_file_ids | uuid[] | no | `'{}'` | |
| book_value_total | numeric(18,2) | yes | — | Snapshot |
| sale_value | numeric(18,2) | yes | — | |
| currency | char(3) | yes | — | |
| status | disposal_status | no | `'pending_approval'` | |
| requested_by | uuid | no | — | |
| completed_at | timestamptz | yes | — | |
| branch_id | uuid | yes | — | One request per branch; write-offs numbered `WO-{seq:4}`, disposals `DS-{seq:4}` |
| approved_at | timestamptz | yes | — | Disposals wait for collection after this |
| collection_date | date | yes | — | Planned pickup, then the date collected |
| collected_by | text | yes | — | |
| closed_reason | text | yes | — | Why rejected or cancelled |

Marking a disposal done voids the active tags, sets the assets `disposed` and keeps them in the register. A write-off of an asset cancels any disposal request still open for it.

#### `operation_locks`

`(company_id, asset_id)` primary key, `op_type` (transfer, checkout, service, disposal), `ref_id`. Filled only by triggers on `transfer_items`, `checkouts`, `maintenance_logs` and `disposals`, so an asset is in at most one open operation. Write-offs are not locks: they sit on a missing case, already unique per asset.

`npm run check:operations` (in `db/`) reports any asset whose status disagrees with these records.

### 10.9 `approval_rules` (std)

Approval chains per action (e.g. write-off: You → Branch Manager → Finance).

| Column | Type | Null | Default | Notes |
| --- | --- | --- | --- | --- |
| entity_type | approval_entity | no | — | |
| min_value | numeric(18,2) | yes | — | Rule applies from this value |
| steps | jsonb | no | — | `[{step:1, role_id:…}, {step:2, role_id:…}]` |
| requires_two_people | boolean | no | `true` | |

### 10.10 `approvals` (std)

| Column | Type | Null | Default | Notes |
| --- | --- | --- | --- | --- |
| entity_type | approval_entity | no | — | |
| entity_id | uuid | no | — | |
| step | smallint | no | — | Unique (entity_type, entity_id, step) |
| approver_role_id | uuid | yes | — | |
| approver_user_id | uuid | yes | — | Who decided |
| requested_by | uuid | no | — | |
| decision | approval_decision | no | `'pending'` | |
| comment | text | yes | — | |
| decided_at | timestamptz | yes | — | |

Trigger `approver_not_requester()` enforces the two-person rule.

### 10.11 `depreciation_runs` and `depreciation_entries` (std) — later release

`depreciation_runs`: period_start date, period_end date, status job_state, run_by uuid, posted_at timestamptz, gl_export_file_id uuid.
`depreciation_entries`: run_id uuid, asset_id uuid, opening numeric(18,2), depreciation numeric(18,2), closing numeric(18,2), gl_account_id uuid, posted boolean. Unique (run_id, asset_id). Feeds the asset **Financial** tab.

---

## 11. Users, roles and sign-in

### 11.1 `users` (std)

Added: `pin_must_change` (0038): an administrator-set PIN must be replaced at first handheld sign-in. `attempts_cleared_at` (0039): wrong handheld PINs before this time are not counted, because `login_attempts` is append-only. A `locked` user with `locked_until` in the past is treated as unlocked; `locked` with no `locked_until` is an administrator lock.

Lookups before a company is known (opening an invite or reset link): `app.auth_find_invite(token_hash)` and `app.auth_find_reset(token_hash)`, `SECURITY DEFINER`, executable by `app_api` only.

| Column | Type | Null | Default | Notes |
| --- | --- | --- | --- | --- |
| full_name | text | no | — | |
| email | citext | yes | — | Web sign-in. Unique (company_id, email) where not null |
| login_id | text | yes | — | Handheld user ID. Unique (company_id, login_id) where not null |
| employee_id | uuid | yes | — | FK `employees.id` (badge sign-in uses the employee badge) |
| role_id | uuid | no | — | FK `roles.id` |
| signs_in_on | sign_in_client | no | `'web'` | web, handheld, both |
| status | user_status | no | `'invited'` | |
| password_hash | text | yes | — | Argon2id. Web only |
| pin_hash | text | yes | — | Argon2id. Handheld PIN |
| pin_set_at | timestamptz | yes | — | |
| mfa_enabled | boolean | no | `false` | |
| mfa_secret_enc | bytea | yes | — | Encrypted TOTP secret |
| mfa_enrolled_at | timestamptz | yes | — | |
| failed_attempts | smallint | no | `0` | |
| locked_until | timestamptz | yes | — | |
| last_login_at | timestamptz | yes | — | |
| last_active_at | timestamptz | yes | — | |
| password_changed_at | timestamptz | yes | — | |
| must_change_password | boolean | no | `false` | |
| default_branch_id | uuid | yes | — | |
| avatar_file_id | uuid | yes | — | |
| deactivated_reason | text | yes | — | |

### 11.2 `mfa_recovery_codes` (std)

| Column | Type | Null | Default | Notes |
| --- | --- | --- | --- | --- |
| user_id | uuid | no | — | |
| code_hash | text | no | — | SHA-256; shown once |
| used_at | timestamptz | yes | — | Each code works once |

### 11.3 `password_resets` (std)

| Column | Type | Null | Default | Notes |
| --- | --- | --- | --- | --- |
| user_id | uuid | no | — | |
| token_hash | text | no | — | |
| expires_at | timestamptz | no | — | Short |
| used_at | timestamptz | yes | — | |
| requested_ip | inet | yes | — | |

### 11.4 `roles` (std)

| Column | Type | Null | Default | Notes |
| --- | --- | --- | --- | --- |
| name | text | no | — | Unique (company_id, name) |
| description | text | yes | — | |
| is_system | boolean | no | `false` | System roles can be copied, not deleted |
| data_scope | data_scope | no | `'own_branches'` | "Data scope" in the role editor |
| colour | text | yes | — | Badge colour |

### 11.5 `permissions` (global, no company_id)

| Column | Type | Null | Default | Notes |
| --- | --- | --- | --- | --- |
| key | text | no | — | PK, e.g. `asset.view_financial`, `audit.approve`, `device.wipe` |
| module | text | no | — | For the matrix grouping and module colour |
| label | text | no | — | |
| supports_scope | boolean | no | `true` | ◐ "Own branches only" possible |
| needs_second_person | boolean | no | `false` | e.g. write-off approval, handheld wipe |

Seeded from `packages/shared/permissions`.

### 11.6 `role_permissions`

| Column | Type | Null | Default | Notes |
| --- | --- | --- | --- | --- |
| company_id | uuid | no | — | |
| role_id | uuid | no | — | PK (role_id, permission_key) |
| permission_key | text | no | — | FK `permissions.key` |
| level | text | no | `'full'` | full, own_branches |

### 11.7 `user_scopes` (std)

| Column | Type | Null | Default | Notes |
| --- | --- | --- | --- | --- |
| user_id | uuid | no | — | |
| scope_all | boolean | no | `false` | |
| branch_id | uuid | yes | — | |
| location_id | uuid | yes | — | Optional narrower scope |

The API builds `app.scope_paths` from these rows on each request.

### 11.8 `invites` (std)

Added in migration 0038: `login_id` (handheld user ID chosen for the invite), `revoked_at`, `revoked_by`, `resent_at`, `resend_count`. One pending invite per email (`uq_invites_pending_email`). A pending invite past `expires_at` is shown as expired; a job marks it. Sending a new link replaces `token_hash`, so the old link stops.

| Column | Type | Null | Default | Notes |
| --- | --- | --- | --- | --- |
| email | citext | no | — | |
| full_name | text | yes | — | |
| role_id | uuid | no | — | |
| branch_ids | uuid[] | no | `'{}'` | |
| signs_in_on | sign_in_client | no | `'web'` | |
| token_hash | text | no | — | |
| expires_at | timestamptz | no | — | 72 hours |
| status | invite_status | no | `'pending'` | Works once |
| invited_by | uuid | no | — | |
| accepted_user_id | uuid | yes | — | |
| accepted_at | timestamptz | yes | — | |

### 11.9 `sessions` (std)

| Column | Type | Null | Default | Notes |
| --- | --- | --- | --- | --- |
| user_id | uuid | no | — | |
| client | session_client | no | — | |
| device_id | uuid | yes | — | Handheld sessions |
| last_seen_at | timestamptz | no | — | |
| expires_at | timestamptz | no | — | |
| ip | inet | yes | — | |
| user_agent | text | yes | — | |
| mfa_passed_at | timestamptz | yes | — | |
| revoked_at | timestamptz | yes | — | "Sign out" / "Sign user out" |
| revoked_reason | text | yes | — | |

### 11.10 `refresh_tokens` (std)

| Column | Type | Null | Default | Notes |
| --- | --- | --- | --- | --- |
| session_id | uuid | no | — | |
| token_hash | text | no | — | SHA-256. Unique |
| family_id | uuid | no | — | Rotation family |
| issued_at | timestamptz | no | — | |
| expires_at | timestamptz | no | — | |
| used_at | timestamptz | yes | — | Reuse of a used token revokes the family |
| revoked_at | timestamptz | yes | — | |

### 11.11 `login_attempts` (append-only)

| Column | Type | Null | Default | Notes |
| --- | --- | --- | --- | --- |
| id, company_id | uuid | | | company_id null when unknown |
| identifier_hash | text | no | — | Hash of email/login_id (no plain identifier) |
| client | session_client | no | — | |
| device_id | uuid | yes | — | |
| ip | inet | yes | — | |
| success | boolean | no | — | |
| failure_reason | text | yes | — | bad_password, bad_pin, locked, mfa_failed, device_disabled |
| attempted_at | timestamptz | no | `now()` | |

---

## 12. Handheld devices, enrolment and app releases

### 12.1 `device_profiles` (std, soft)

"Settings profile" chosen at enrolment; remote settings pushed to handhelds.

| Column | Type | Null | Default | Notes |
| --- | --- | --- | --- | --- |
| name | text | no | — | |
| rfid_power_dbm | smallint | no | `20` | 5–30 |
| gen2_session | text | no | `'S1'` | S0–S3 |
| default_read_mode | text | no | `'continuous'` | |
| auto_lock_minutes | smallint | no | `5` | |
| offline_limit_hours | integer | no | `72` | Max time offline before sign-in is blocked |
| allowed_branch_ids | uuid[] | no | `'{}'` | |
| beep_enabled | boolean | no | `true` | |
| high_contrast | boolean | no | `false` | |
| default_scan_mode | text | no | `'rfid'` | `rfid`, `barcode` |

### 12.2 `devices` (std)

| Column | Type | Null | Default | Notes |
| --- | --- | --- | --- | --- |
| name | text | no | — | e.g. CW-C72-014. Unique (company_id, name) |
| serial_number | text | no | — | Unique (company_id, serial_number) |
| model | text | no | — | C72, C66 |
| branch_id | uuid | no | — | |
| profile_id | uuid | yes | — | FK `device_profiles.id` |
| settings_override | jsonb | no | `'{}'` | Per-device remote settings |
| public_key | text | no | — | SPKI from Android Keystore (device signs requests) |
| key_attestation | jsonb | yes | — | |
| status | device_status | no | `'pending_approval'` | |
| approved_by | uuid | yes | — | |
| approved_at | timestamptz | yes | — | |
| app_version | text | yes | — | |
| app_version_code | integer | yes | — | |
| os_version | text | yes | — | |
| reader_firmware | text | yes | — | |
| battery_pct | smallint | yes | — | |
| is_charging | boolean | yes | — | |
| current_user_id | uuid | yes | — | "Signed in" |
| last_seen_at | timestamptz | yes | — | |
| last_sync_at | timestamptz | yes | — | |
| pending_upload_count | integer | no | `0` | "Waiting to sync" |
| disabled_reason | text | yes | — | |
| wipe_requested_at | timestamptz | yes | — | Needs a second person |
| wiped_at | timestamptz | yes | — | |
| wipe_approved_at | timestamptz | yes | — | The handheld is told to wipe from then on |
| is_pilot | boolean | no | `false` | Gets new app versions first |
| storage_used_bytes, storage_total_bytes | bigint | yes | — | |
| settings_version | integer | no | `1` | Raised on each settings change |
| settings_applied_version | integer | yes | — | Version the handheld says it runs |
| offline_notified_at | timestamptz | yes | — | "Offline for 24 h" sent once |
| telemetry_at | timestamptz | yes | — | Telemetry kept at most every 5 minutes |

Status shown on screen is derived: `disabled`, `wiped`, `pending` from `status`; otherwise offline when not seen for 15 minutes, syncing when uploads are pending, else online.

### 12.3 `device_enrolment_codes` (std)

| Column | Type | Null | Default | Notes |
| --- | --- | --- | --- | --- |
| code_hash | text | no | — | One-time code / QR payload hash |
| branch_id | uuid | no | — | |
| device_name | text | no | — | |
| profile_id | uuid | yes | — | |
| expires_at | timestamptz | no | — | 15 minutes |
| status | enrol_code_status | no | `'active'` | |
| used_at | timestamptz | yes | — | |
| used_by_device_id | uuid | yes | — | |

### 12.4 `device_telemetry` (append-only, partitioned by month)

| Column | Type | Null | Default | Notes |
| --- | --- | --- | --- | --- |
| id, company_id | uuid | | | |
| device_id | uuid | no | — | |
| recorded_at | timestamptz | no | — | |
| battery_pct | smallint | yes | — | |
| reader_connected | boolean | yes | — | |
| reader_temp_c | smallint | yes | — | |
| network | text | yes | — | wifi, mobile, offline |
| pending_upload_count | integer | yes | — | |
| app_version | text | yes | — | |

Feeds "Recent activity on this handheld" together with `activity_log`.

### 12.5 `apk_releases` (std)

| Column | Type | Null | Default | Notes |
| --- | --- | --- | --- | --- |
| version_name | text | no | — | |
| version_code | integer | no | — | Unique (company_id, version_code) |
| file_id | uuid | no | — | |
| sha256 | char(64) | no | — | Checked before install |
| signing_cert_sha256 | char(64) | no | — | Must equal the company release key |
| whats_new | text | yes | — | |
| is_mandatory | boolean | no | `false` | |
| min_allowed | boolean | no | `false` | Not used. The minimum is `companies.settings.devices` |
| install_timing | text | no | `'when_idle'` | `when_idle`, `next_sign_in` |
| status | release_status | no | `'draft'` | |
| released_at | timestamptz | yes | — | |

### 12.6 `apk_rollouts` (std)

| Column | Type | Null | Default | Notes |
| --- | --- | --- | --- | --- |
| release_id | uuid | no | — | |
| target | text | no | — | `group`, `branch`, `device`, `all` |
| target_ids | uuid[] | no | `'{}'` | |
| percent | smallint | no | `100` | |
| paused | boolean | no | `false` | |
| installed_count | integer | no | `0` | |
| failed_count | integer | no | `0` | |

Install counts on screen are counted from `devices.app_version_code`; the two counters above are not used.

### 12.7 `apk_install_results`

One row per release and handheld: `ok`, `reason`, `reported_at`. Unique (release_id, device_id).

### 12.8 `device_request_nonces`

(`device_id`, `nonce`) of signed handheld requests, so each is accepted once. Rows older than the time window are removed by a job.

### 12.9 Rules and lookups

- `companies.settings.devices`: `min_version_name`, `min_version_code`, `release_cert_sha256`.
- `app.auth_find_device(uuid)` and `app.auth_find_enrol_code(hash)` are SECURITY DEFINER lookups used before the company is known.
- `app.maintain_partitions()` creates coming monthly partitions and drops telemetry older than 6 months.
- Handheld protocol: [HANDHELD-API.md](HANDHELD-API.md).

---

## 13. Sync (offline handheld)

### 13.1 `offline_packages` (std)

What each handheld keeps for offline work (task locations are downloaded automatically; "Download this location" adds more).

| Column | Type | Null | Default | Notes |
| --- | --- | --- | --- | --- |
| device_id | uuid | no | — | |
| location_id | uuid | no | — | Unique (device_id, location_id) |
| reason | text | no | — | task, manual |
| asset_count | integer | no | `0` | |
| downloaded_at | timestamptz | yes | — | |
| expires_at | timestamptz | yes | — | |

### 13.2 `sync_cursors` (std)

| Column | Type | Null | Default | Notes |
| --- | --- | --- | --- | --- |
| device_id | uuid | no | — | |
| stream | text | no | — | assets, locations, masters, tasks, watchlists, settings. Unique (device_id, stream) |
| cursor_updated_at | timestamptz | no | — | Keyset cursor part 1 |
| cursor_id | uuid | no | — | Keyset cursor part 2 |
| last_pulled_at | timestamptz | no | — | |

### 13.3 `sync_batches` (std)

Each upload from a handheld.

| Column | Type | Null | Default | Notes |
| --- | --- | --- | --- | --- |
| device_id | uuid | no | — | |
| user_id | uuid | no | — | |
| client_batch_id | uuid | no | — | Unique (company_id, client_batch_id) — idempotent replay |
| direction | sync_direction | no | `'up'` | |
| item_count | integer | no | — | |
| applied_count | integer | no | `0` | |
| rejected_count | integer | no | `0` | |
| status | sync_batch_status | no | — | |
| received_at | timestamptz | no | `now()` | |
| client_created_at | timestamptz | no | — | |

### 13.4 `sync_conflicts` (std)

| Column | Type | Null | Default | Notes |
| --- | --- | --- | --- | --- |
| batch_id | uuid | no | — | |
| entity_type | text | no | — | |
| entity_id | uuid | no | — | |
| client_version | integer | yes | — | |
| server_version | integer | yes | — | |
| client_payload | jsonb | no | — | |
| resolution | conflict_resolution | no | — | |
| resolved_by | uuid | yes | — | When manual |

### 13.5 `idempotency_keys` (std, retained 7 days)

| Column | Type | Null | Default | Notes |
| --- | --- | --- | --- | --- |
| key | text | no | — | Unique (company_id, key, route) |
| user_id | uuid | yes | — | |
| device_id | uuid | yes | — | |
| route | text | no | — | |
| request_hash | char(64) | no | — | |
| response_status | smallint | no | — | |
| response_body | jsonb | yes | — | |

---

## 14. Reports, exports, saved views and dashboard

### 14.1 `report_definitions` (global, no company_id)

Catalogue for **All reports**: 28 active reports in 8 groups. The queries live in `apps/api/src/reports`, one registry entry per key. Rows with `is_active = false` are older keys kept only so existing references stay valid.

| Column | Type | Null | Default | Notes |
| --- | --- | --- | --- | --- |
| key | text | no | — | PK, e.g. `audit_coverage_by_branch` |
| group_key | text | no | — | register, tagging, audits, missing, movements, maintenance, finance, system |
| title | text | no | — | |
| required_permission | text | no | — | |
| default_filters | jsonb | no | `'{}'` | |
| supports_chart | boolean | no | `true` | |
| view_type | text | no | `'list'` | graph, list, detail |
| sort_order | integer | no | `0` | Order in the catalogue |
| description | text | yes | — | |
| is_active | boolean | no | `true` | Only active reports are listed or run |

### 14.2 `saved_reports` (std)

| Column | Type | Null | Default | Notes |
| --- | --- | --- | --- | --- |
| report_key | text | no | — | FK `report_definitions.key` |
| name | text | no | — | |
| filters | jsonb | no | — | |
| owner_user_id | uuid | no | — | |
| shared_with_role_ids | uuid[] | no | `'{}'` | |

### 14.3 `report_schedules` (std)

| Column | Type | Null | Default | Notes |
| --- | --- | --- | --- | --- |
| saved_report_id | uuid | no | — | |
| frequency | schedule_frequency | no | — | |
| send_time | time | no | — | Company time zone |
| day_of_week | smallint | yes | — | |
| day_of_month | smallint | yes | — | |
| format | export_format | no | `'xlsx'` | |
| period | text | no | — | last_week, last_month, month_to_date … |
| recipient_user_ids | uuid[] | no | `'{}'` | Users/roles only — never outside addresses |
| recipient_role_ids | uuid[] | no | `'{}'` | |
| is_paused | boolean | no | `false` | |
| last_sent_at | timestamptz | yes | — | |
| next_run_at | timestamptz | no | — | |
| last_error | text | yes | — | Why the last run did not reach everyone |

One schedule per saved report (unique `saved_report_id`). Each recipient gets their own export, built with their own branches and permissions, and an in-app notification with a sign-in link; the file is never attached. Email delivery is not built yet.

### 14.4 `exports` (std)

| Column | Type | Null | Default | Notes |
| --- | --- | --- | --- | --- |
| kind | text | no | — | report, asset_register, activity_log, company_data |
| report_key | text | yes | — | |
| filters | jsonb | no | `'{}'` | |
| format | export_format | no | — | |
| include_chart | boolean | no | `false` | |
| include_asset_rows | boolean | no | `false` | |
| include_diffs | boolean | no | `false` | Activity log export |
| include_ips | boolean | no | `false` | Activity log export |
| status | job_state | no | `'queued'` | |
| progress_pct | smallint | no | `0` | |
| row_count | bigint | yes | — | |
| file_id | uuid | yes | — | |
| job_id | uuid | yes | — | |
| requested_by | uuid | no | — | |
| expires_at | timestamptz | no | — | 7 days |
| title | text | yes | — | Shown in Exports |
| scope_snapshot | jsonb | yes | — | Branches, money visibility and permissions the file was built with; checked again on download. Null for rows written by other screens, which keep no file |
| error | text | yes | — | |
| saved_report_id | uuid | yes | — | Set for scheduled runs |

Report exports use this table as their queue (`FOR UPDATE SKIP LOCKED`). CSV cells starting with `= + - @` are escaped, and Excel text is written as text (formula injection guard).

#### `export_downloads`

Single-use download links, valid 5 minutes. Only the SHA-256 hash of the token is stored; company row security.

| Column | Type | Null | Default | Notes |
| --- | --- | --- | --- | --- |
| id | uuid | no | `gen_random_uuid()` | PK |
| company_id | uuid | no | — | |
| export_id | uuid | no | — | Deleted with its export |
| user_id | uuid | no | — | Only this user may use the link |
| token_hash | text | no | — | Unique |
| ip | inet | yes | — | |
| expires_at | timestamptz | no | — | |
| downloaded_at | timestamptz | yes | — | Set on first use |
| created_at | timestamptz | no | `now()` | |

Report sort and due-date indexes: `app.assets (company_id, name|cost|book_value, id)` (migration 0033) and `app.maintenance_due (company_id, next_due_date, id)` (0034).

### 14.5 `saved_views` (std)

Saved filters/tabs on list pages (e.g. Asset register: All assets, Untagged, Missing, "+ Save view").

| Column | Type | Null | Default | Notes |
| --- | --- | --- | --- | --- |
| page_key | text | no | — | assets, audits, missing, devices, activity … |
| name | text | no | — | |
| filters | jsonb | no | — | |
| columns | jsonb | yes | — | Visible columns and order |
| sort | jsonb | yes | — | |
| owner_user_id | uuid | yes | — | Null = company-wide |
| is_system | boolean | no | `false` | |
| sort_order | integer | no | `0` | |

### 14.6 `dashboard_layouts` (std)

"Customize widgets" — saved per user; also the handheld dashboard customise screen.

| Column | Type | Null | Default | Notes |
| --- | --- | --- | --- | --- |
| user_id | uuid | no | — | Unique (user_id, client) |
| client | session_client | no | — | web, handheld |
| widgets | jsonb | no | — | `[{key, visible, order, size}]` |

---

## 15. Notifications

### 15.0 `notification_events` (global, no company_id; migration 0040, RLS in 0041)

The events the system really sends, with the wording shown on the Notifications page. Read by everyone, changed only by migrations. Columns: `key` (primary), `module`, `label`, `who` (who is told by default), `sort_order`. Seeded with 17 events: asset_missing, watchlist_hit, writeoff_requested, audit_submitted, audit_rejected, transfer_requested, transfer_received, checkout_overdue, checkout_damaged, clearance_reminder, maintenance_due, disposal_requested, device_enrol_pending, device_offline, invite_accepted, user_reset_requested, report.ready. Migration 0042 adds six more (transfer_dispatched, audit_overdue, user_locked, export_failed, restore_requested, webhook_paused), so the catalogue now holds 23 events, every one of which is sent by real code (a test checks the list against the code). Extra columns: `required` (a person cannot mute it in the app), `handheld_ok` (suits a handheld), `default_in_app`, `default_email`, `default_handheld` (used when a company has no rule row for it).

### 15.1 `notification_rules` (std)

Settings › Notifications grid (event × Email / In app / Handheld). Every event has a row per company. People of the roles in `recipient_role_ids` are told as well as the usual recipients (limited to the asset's branch when the event names one). Email and handheld choices are stored but nothing is sent by those channels yet.

| Column | Type | Null | Default | Notes |
| --- | --- | --- | --- | --- |
| event_key | text | no | — | e.g. audit_submitted, asset_missing, watchlist_hit, transfer_received, device_offline. Unique (company_id, event_key) |
| email | boolean | no | `false` | |
| in_app | boolean | no | `true` | |
| handheld | boolean | no | `false` | |
| recipient_role_ids | uuid[] | no | `'{}'` | |

### 15.2 `notifications` (std)

One row per person per channel. In app rows are the inbox; email and handheld rows are the delivery queue. Everyone reads only their own (routes filter by the signed-in person). Migration 0042 adds: `dedupe_key` (unique with `user_id` and `channel`; a second alert with the same key is skipped), `link`, `area` (the module, for filtering), `cleared_at`, `attempts`, `last_attempt_at`, `error` (set after the 5th failed email), `delivered_at` (handheld). Email rows are created only when a mail server is configured; they are tried again after 1, 5, 30 and 120 minutes. The daily job `app.clean_notifications()` deletes read rows older than 90 days, any row older than 12 months, and failed email rows older than 30 days. `app.waiting_email(n)` and `app.mark_email(id, ok, error)` let the sender job work across companies.

| Column | Type | Null | Default | Notes |
| --- | --- | --- | --- | --- |
| user_id | uuid | no | — | |
| event_key | text | no | — | |
| title | text | no | — | |
| body | text | yes | — | |
| payload | jsonb | no | `'{}'` | `{entity_type, entity_id, link}` |
| channel | notification_channel | no | — | |
| sent_at | timestamptz | yes | — | |
| read_at | timestamptz | yes | — | |

Index `(user_id, read_at nulls first, created_at desc)`.

### 15.3 `notification_preferences` (std; migration 0042)

A person's own choices per event: `in_app`, `email`, `handheld` (default true). A person can turn a channel off for themselves, never on when the company has it off; required events still show in the app. Unique `(user_id, event_key)`.

---

## 16. Settings, numbering, integrations and data

### 16.1 Company settings document (`companies.settings`)

Validated jsonb. Every change also writes `settings_history` and `activity_log`.

`settings.missing` (added by migration 0022, edited in the web "Missing rules" window): `age_bucket_days` (default `[7,30,90]`), `writeoff_suggest_after_days` (30), `default_watch_days` (30), `hit_dedupe_minutes` (10), `live_refresh_seconds` (15). `app.seed_missing_defaults(company_id)` fills these, the write-off numbering rule and the default approval chain (Branch Manager → Finance).

`settings.operations` (added by migration 0025, edited in the web "Operations rules" window): `default_checkout_days` (14), `due_soon_days` (7), `transfer_overdue_days` (7), `maintenance_due_soon_days` (7), `contract_warning_days` (90), `live_refresh_seconds` (30). `app.seed_operations_defaults(company_id)` fills these and the default approval chains: transfer (Branch Manager) and disposal (Branch Manager → Finance).

| Path | Type | Example | Screen |
| --- | --- | --- | --- |
| `audit.default_frequency_days` | int | 30 | Audit rules |
| `audit.auto_complete_idle_seconds` | int | 10 | "No new tags for 10 s" hint on the handheld |
| `audit.require_reviewer_note_when_missing_pct_over` | numeric | 5 | Audit rules |
| `audit.misplaced_action` | text | flag_to_move | Audit rules |
| `audit.found_from_lost_auto_recover` | bool | true | Audit rules |
| `security.web.mfa` | text | required_all / required_admins | Security |
| `security.web.session_idle_minutes` | int | 30 | Security |
| `security.web.password_min_length` | int | 12 | Security |
| `security.web.lockout_attempts` | int | 5 | Security |
| `security.web.lockout_minutes` | int | 15 | Security |
| `security.handheld.pin_length` | int | 6 | Security |
| `security.handheld.badge_sign_in` | bool | true | Security |
| `security.handheld.offline_limit_hours` | int | 72 | Security |
| `security.network.allowed_ips` | cidr[] | [] | Security |
| `retention.activity_log_months` | int | 84 | Data and backups |
| `retention.scan_reads_months` | int | 24 | Data and backups |
| `retention.exports_days` | int | 7 | Data and backups |
| `branding.primary_colour` | text | #1F5EFF | Branding |
| `_v.<section>` | int | 3 | Version of each section (`company`, `security`, `audit-rules`, `retention`). A save must send the version it read; a different one is refused with 409 |

Where each setting is used: `audit.default_frequency_days` sets `next_audit_due` when a location has no frequency of its own; `audit.require_reviewer_note_when_missing_pct_over` makes a manual approval need a note; `audit.misplaced_action` decides what approval does with an asset found in another location; `security.web.*` are read at sign-in, at password change and on every request (idle time); `security.network.allowed_ips` is checked at sign-in and on every request (403 `IP_BLOCKED`), and a save that would lock out the person saving is refused; `security.handheld.*` are sent to handhelds with their settings (the offline limit is capped by the company limit); `retention.*` are used by the daily retention job.

Rules read on every request are kept for 30 seconds and cleared when settings are saved.

`companies.short_code` (migration 0040, unique, 2–8 capital letters or digits) is the `{company}` part of number patterns. `settings_history` has a `version` column and its `section` is one of company, numbering, audit_rules, security, notifications, integrations, data (logo changes are filed under company; retention and restore under data).

### 16.2 `numbering_rules` (std)

Settings › Numbering (pattern + live example).

| Column | Type | Null | Default | Notes |
| --- | --- | --- | --- | --- |
| id_kind | id_kind | no | — | Unique (company_id, id_kind, branch_id) |
| branch_id | uuid | yes | — | Null = company-wide |
| pattern | text | no | — | e.g. `AST-{seq:6}`, `TR-{seq}`, `PB-{seq}`, `{branch}-{yyyy}-{seq:5}` |
| next_value | bigint | no | `1` | Taken with `UPDATE … RETURNING` in the same transaction |
| reset_period | text | no | `'never'` | never, yearly, monthly |
| last_reset_at | timestamptz | yes | — | |

Patterns must contain `{seq}` or `{seq:N}` (checked in the database too) and may use `{yyyy}`, `{yy}`, `{mm}`, `{branch}`, `{company}`. A branch rule is used instead of the company rule for that branch. `reset_period` yearly or monthly starts again at 1 when the period changes. The next number can only go up. Asset IDs, print batches, tagging jobs, audit plans and sessions, transfers, check-outs, maintenance, issues, disposals and write-offs all take their number from `takeNumber` (`apps/api/src/lib/numbering.ts`), with the row locked so two people never get the same number.

### 16.3 `api_keys` (std)

Keys look like `rak_` plus 40 characters and are shown once. A key can read assets, locations and reports or create assets (scopes `assets.read`, `assets.create`, `locations.read`, `reports.read`); each scope needs the creator to hold the matching permission, and a key acts with its creator's current permissions. Keys are used on `/api/v1/…` only (never on the web routes), limited to 120 calls a minute each, and looked up through the function `app.auth_find_api_key(hash)`.

| Column | Type | Null | Default | Notes |
| --- | --- | --- | --- | --- |
| name | text | no | — | |
| key_prefix | text | no | — | First 8 chars, shown in the list |
| key_hash | text | no | — | SHA-256 of the full key; key shown once |
| scopes | text[] | no | — | "Access" checkboxes (permission keys) |
| allowed_ips | cidr[] | no | `'{}'` | |
| expires_at | timestamptz | yes | — | |
| last_used_at | timestamptz | yes | — | |
| revoked_at | timestamptz | yes | — | |

### 16.4 `webhooks` (std, soft)

| Column | Type | Null | Default | Notes |
| --- | --- | --- | --- | --- |
| url | text | no | — | HTTPS only; private/internal addresses blocked |
| events | text[] | no | — | |
| secret_enc | bytea | no | — | HMAC-SHA256 signing secret, encrypted |
| last_delivery_at | timestamptz | yes | — | |
| last_status | webhook_delivery_status | yes | — | |

Added by migration 0040: `paused_at` (set when a webhook has failed for 24 hours; administrators are told and can resume it), `failure_since`, `secret_shown_at`. Messages carry `X-Signature: sha256=<HMAC-SHA256 of "<timestamp>.<body>" with the secret>`, `X-Webhook-Timestamp`, `X-Webhook-Id` and `X-Webhook-Event`. Addresses must be public HTTPS; private, loopback and link-local addresses are refused when saved and again at delivery; redirects are not followed; the wait for an answer is 10 seconds. Events: asset.created, asset.updated, asset.disposed, asset.missing, audit.approved, transfer.received.

### 16.5 `webhook_deliveries` (append-only, partitioned by month)

Each attempt adds a row (rows are never changed). The newest row for a webhook and message id is its current state; `attempt` holds the number of the next try. Seven tries in all, waiting 1, 5, 30 minutes, 2, 6 and 12 hours between them.

| Column | Type | Null | Default | Notes |
| --- | --- | --- | --- | --- |
| id, company_id | uuid | | | |
| webhook_id | uuid | no | — | |
| event | text | no | — | |
| payload | jsonb | no | — | |
| attempt | smallint | no | `1` | Retried up to 24 h |
| status | webhook_delivery_status | no | — | |
| response_code | smallint | yes | — | |
| next_retry_at | timestamptz | yes | — | |
| created_at | timestamptz | no | `now()` | |

### 16.6 `integrations` (std)

ERP, SSO and email cards.

| Column | Type | Null | Default | Notes |
| --- | --- | --- | --- | --- |
| kind | text | no | — | erp, sso, email. Unique (company_id, kind) |
| provider | text | yes | — | |
| config | jsonb | no | `'{}'` | Non-secret settings |
| secret_ref | text | yes | — | Reference into the secrets manager |
| is_enabled | boolean | no | `false` | |
| last_checked_at | timestamptz | yes | — | |

Added by migration 0040: `last_check_ok`, `last_check_message`. The connectors themselves are not built; a test says so.

### 16.7 `restore_requests` (std)

Migration 0040 adds `approved_by`, `approved_at` and `decision_note`, and a check that the approver is not the requester. The app records the request and the second administrator's decision; it does not restore anything.

### 16.8 `backup_status` (std; written by the backup job, read by the page)

`finished_at`, `ok`, `size_bytes`, `note`. Empty until a backup job reports; the page then says no backup job is configured.

### 16.9 Functions added by migration 0040

`app.apply_retention(scan_months, activity_months, webhook_months)` detaches monthly partitions older than the limit from `activity_log`, `scan_reads` and `webhook_deliveries` and moves them to the `archive` schema (the activity log hash chain is left valid). It runs daily from the API's retention job, using the shortest limit among companies. `app.auth_find_api_key(hash)` finds a key before the company is known.

| Column | Type | Null | Default | Notes |
| --- | --- | --- | --- | --- |
| requested_by | uuid | no | — | |
| restore_to | timestamptz | no | — | Point-in-time |
| reason | text | no | — | |
| status | restore_status | no | `'requested'` | Needs a second Company Admin (approvals) |
| completed_at | timestamptz | yes | — | |

### 16.8 `settings_history` (append-only)

| Column | Type | Null | Default | Notes |
| --- | --- | --- | --- | --- |
| id, company_id | uuid | | | |
| section | text | no | — | company, numbering, audit_rules, security, notifications, integrations, data |
| before | jsonb | no | — | |
| after | jsonb | no | — | |
| changed_by | uuid | no | — | |
| changed_at | timestamptz | no | `now()` | |

---

## 17. Activity log (tamper-evident)

### 17.1 `activity_log` (append-only, partitioned by month on `occurred_at`)

| Column | Type | Null | Default | Notes |
| --- | --- | --- | --- | --- |
| id | uuid | no | `gen_random_uuid()` | Shown as event ID |
| seq | bigint | no | — | Per-company sequence (gap check) |
| company_id | uuid | no | — | |
| occurred_at | timestamptz | no | `now()` | |
| actor_user_id | uuid | yes | — | |
| actor_device_id | uuid | yes | — | |
| actor_api_key_id | uuid | yes | — | |
| ip | inet | yes | — | |
| category | text | no | — | data, security, export, sign_in, device, settings |
| module | text | no | — | For the module tag |
| action | text | no | — | e.g. asset.update, user.sign_in_failed, export.download |
| entity_type | text | yes | — | |
| entity_id | uuid | yes | — | |
| branch_id | uuid | yes | — | For the branch filter |
| summary | text | no | — | "What happened" |
| before | jsonb | yes | — | Sensitive fields redacted |
| after | jsonb | yes | — | |
| request_id | text | yes | — | |
| prev_hash | char(64) | no | — | Hash of the previous row (per company) |
| hash | char(64) | no | — | SHA-256(prev_hash ‖ canonical row) |

- Unique (company_id, seq).
- No UPDATE/DELETE for any role; a nightly job (`runActivityChainJob`) re-computes the chain and records the result in `activity_log_checks`, which drives the "Log checked · no gaps or edits" badge. It checks only what is new since the last good check, and everything still held once a week. It also runs five minutes after the server starts.
- Two row triggers run before each insert, in name order: `trg_activity_log_0_prepare` hides sensitive values in `before` and `after` (exact key names such as `password`, `token`, `totp_secret`, `api_key`, at any depth; replaced by `[hidden]`) and fills a missing `branch_id` from the asset or location the entry is about; then `trg_activity_log_chain_hash` makes `seq`, `prev_hash` and `hash`. Hiding happens before the hash, so the chain stays valid.
- Reading is limited to people with `activity.read`; a user whose scope is not all branches sees entries of their branches and their own entries only. Export needs `activity.export`.
- Exporting the log is itself logged (`activity.export_requested`, `activity.export_downloaded`, category `export`). Exports use the `exports` table with kind `activity_log`, at most 500,000 entries, five an hour per person.
- Old months move to the `archive` schema (`app.apply_retention`). The check does not need them: `app.activity_hash_of(company, seq)` finds the hash of the entry just before the first live one, in `app` or `archive`.

### 17.2 `activity_log_checks` (append-only)

| Column | Type | Null | Default | Notes |
| --- | --- | --- | --- | --- |
| id, company_id | uuid | | | |
| checked_at | timestamptz | no | `now()` | |
| from_seq | bigint | no | — | |
| to_seq | bigint | no | — | |
| ok | boolean | no | — | |
| problem | text | yes | — | gap, hash_mismatch |
| kind | text | no | `manual` | nightly, weekly_full, manual |
| duration_ms | integer | yes | — | |
| problem_seq | bigint | yes | — | The entry number where the problem was found |

`app.verify_activity_log_chain(company, from_seq, kind)` runs a check (from the first live entry when `from_seq` is null) and writes one row. A broken chain sends the required notification `activity_chain_broken` to people who hold `activity.export`.

---

## 18. Jobs and summaries

| Object | Type | Purpose |
| --- | --- | --- |
| `pgboss.*` | pg-boss schema | Queue for imports, ZPL generation, exports, report emails, notifications, scheduler, summaries |
| `job_status` | view on `pgboss.job` | id, type, progress_pct, state, result_file_id, created_by — the only thing clients see |
| `summary_location_counts` | table | location_id, expected, tagged, not_tagged, missing, last_audit_found_pct, refreshed_at — refreshed on change + every 15 min |
| `summary_dashboard` | table | company_id, branch_id (null = all), metric_key, period, value, refreshed_at — KPI cards, sparklines, charts |
| `summary_audit_daily` | table | company_id, branch_id, day, found, missing, sessions — "Audit activity · last 14 days" |
| `live_scan_sessions` | view on `scan_sessions` where status in (scanning, paused) | "Live scan sessions" widget (pushed over WebSocket) |

---

## 19. Relationships at a glance

```
companies ─┬─ branches ── locations (tree, ltree) ─┬─ assets ─┬─ asset_tags ── print_batch_items ── print_batches ── zpl_templates ── tag_types
           │                                       │          ├─ asset_photos / asset_documents ── files
           │                                       │          ├─ asset_history (partitioned)
           │                                       │          ├─ asset_issues
           │                                       │          ├─ audit_results ── scan_sessions ── scan_reads (partitioned)
           │                                       │          ├─ missing_cases ── watchlist_hits ── watchlists
           │                                       │          ├─ movements / transfer_items ── transfers
           │                                       │          ├─ checkouts ── employees
           │                                       │          ├─ maintenance_logs ── maintenance_schedules
           │                                       │          └─ disposals ── approvals
           │                                       └─ audit_tasks ── audit_plans
           ├─ categories ── sub_categories ── custom_field_defs
           ├─ manufacturers ── models · vendors · gl_accounts · cost_centres · lookup_values
           ├─ users ── roles ── role_permissions ── permissions
           │     ├─ user_scopes · sessions ── refresh_tokens · mfa_recovery_codes · invites
           │     └─ dashboard_layouts · saved_views · saved_reports ── report_schedules · notifications
           ├─ devices ── device_profiles · device_enrolment_codes · device_telemetry · offline_packages · sync_cursors · sync_batches
           ├─ apk_releases ── apk_rollouts
           ├─ numbering_rules · api_keys · webhooks ── webhook_deliveries · integrations · restore_requests
           └─ activity_log (chained) · settings_history · exports · import_batches
```

FK delete rules: `RESTRICT` everywhere except child rows that only exist with their parent (`asset_photos`, `asset_documents`, `print_batch_items`, `transfer_items`) which use `CASCADE`. Assets and masters are never hard-deleted.

---

## 20. Row-level security

Applied to **every** table in `app` (the CI script `scripts/check-rls.ts` fails the build if one is missing).

```sql
alter table app.<t> enable row level security;
alter table app.<t> force row level security;

-- tenant isolation
create policy <t>_tenant on app.<t>
  using (company_id = current_setting('app.company_id', true)::uuid)
  with check (company_id = current_setting('app.company_id', true)::uuid);

-- branch / location scope (tables with location_path: assets, locations, audit_tasks, scan_sessions)
create policy <t>_scope on app.<t> as restrictive
  using (
    current_setting('app.scope_all', true) = 'true'
    or location_path <@ any (string_to_array(current_setting('app.scope_paths', true), ',')::ltree[])
  );
```

The API sets inside each transaction (`SET LOCAL`): `app.company_id`, `app.user_id`, `app.device_id`, `app.scope_all`, `app.scope_paths`. Tables without `location_path` that hold branch data (transfers, devices, missing_cases …) get the scope policy through a join to `branches`/`assets` in a `security barrier` view, or a `branch_id` scope policy.

---

## 21. Partitioning, retention and volumes

| Table | Expected size | Strategy | Default retention |
| --- | --- | --- | --- |
| assets | 1M+ per company | Indexes in §6.1; keyset paging; trigram search | Never deleted |
| asset_tags | ~1M+ incl. history | Partial unique on active | Kept |
| scan_reads | 1 row per tag per session | Monthly partitions | 24 months, then detached to `archive` |
| audit_results | 1 row per expected asset per session | Plain, indexed by session | Kept |
| asset_history | High | Monthly partitions, append-only | Kept |
| activity_log | High | Monthly partitions, append-only, hash chain | 84 months (setting) |
| device_telemetry | High | Monthly partitions | 6 months |
| webhook_deliveries | Medium | Monthly partitions | 3 months |
| idempotency_keys | Medium | Plain | 7 days |
| exports / files in `exports` bucket | Medium | — | 7 days |
| locations | Up to ~100K | ltree + gist | Kept |

Partitions are created 3 months ahead by a scheduled job.

---

## 21a. Speed at larger volumes

Checked with about 107,000 assets (the plan is for ten times that).

- **Indexes:** `0046` (missing cases by asset and status), `0049` (assets by company, branch and updated date, name, code). `0047` and `0048` rewrite `app.watchlist_has_asset` so a watchlist no longer scans every asset.
- **Page queries:** the asset list picks its page first (limit inside a sub-select) and joins names afterwards.
- **`app.asset_stats` (`0050`):** counts of assets by company, branch, category, location, status, tag state and active flag, kept up to date by statement-level triggers on `app.assets`. The asset list header counts read it for people who see every branch. `app.asset_stats_rebuild()` rebuilds it if it is ever suspected to be wrong.
- **Short-lived cache (`apps/api/src/lib/memo.ts`):** the heavy summary counts (dashboard, assets, tags, audits, locations, masters, operations, maintenance) are kept for 30 seconds per company and user scope, and dropped on any change made through the API. Changes made directly in the database show after at most 30 seconds.
- **Still scanned when cold:** the asset facets (category, location, make, vendor), the filtered total, tag type counts and the dashboard KPIs. At ten times the data expect each to take a few seconds on the first request after a change. Next step if that is too slow: widen `asset_stats` or add per-branch counters.
- Set `SLOW_QUERY_MS=200` to log every query slower than that.

## 21b. Public links and QR contents

- **Setting:** `companies.settings.public_links` = `{enabled, base_url, contact_note}`, edited in Settings › Public links (history section `public_links`, migration `0051`). Default: on, address `WEB_ORIGIN` (`http://localhost:5173`).
- **What a QR holds:**
  - Public links **on**: a web link, `<address>/q/<company code>/LOC/<location code>` for locations and `<address>/q/<company code>/AST/<asset code>` for assets.
  - Public links **off**: the stored plain value (`LOC:<code>` for locations, the asset's `qr_value`).
  - The stored values in `locations.location_tag_qr` and `assets.qr_value` do not change; the QR content is worked out when a label, preview or ZPL file is made (`lib/public-links.ts`). Labels already printed keep what they were printed with.
- **Handheld app (not built yet):** must accept both forms. For a link, read the last two path parts (`LOC` or `AST`, then the code, URL-decoded) and look the item up by code. Plain `LOC:<code>` stays valid.
- **Public page:** `GET /api/public/:company/:kind/:code` (no sign-in; `app.public_find_company` finds the company by code). It shows only name, code, category, make and model, status, condition, place, last audit date, warranty end and tag fitted yes/no for assets; name, type, branch, place and asset count for locations. Never cost, serial number, custodian, vendor or notes. An unknown company, an unknown code and the setting being off all return the same 404. 60 requests a minute per address. The page is `/q/:company/:kind/:code` in the web app.
- **Asset label:** `GET /api/assets/:id/label?tagTypeId=` returns the label in the format of a tag type (size, template, ZPL); `POST /api/assets/:id/label/printed` records a print or ZPL download in the activity log. The RFID Tag tab on an asset uses them to view, print from the browser (true size in mm) or save the ZPL. Photos are not shown on public pages yet.
- **Limit:** a link makes a denser QR than the old short value. On a 15 mm label it is still readable by phone cameras if printed at 300 dpi or better; prefer a short public address.

## 21c. Global search

Built to [plans/search_implementation_plan.md](plans/search_implementation_plan.md). Migrations 0052–0055.

**Table.** `app.search_recent` holds each person's own recent searches (`kind = 'search'`) and recently opened items (`kind = 'item'`): query or entity type/id/label/url, `uses`, `used_at`. Row security: same company **and** `user_id` equal to the signed-in user, so nobody, including an administrator, reads another person's history. The API keeps the newest 8 of each kind and purges rows older than 90 days.

**Why functions.** The `LIKE`/`ILIKE` operators are not "leakproof", so under row security Postgres will not use a trigram index for them and reads the whole table. Two `SECURITY DEFINER` functions, `app.search_assets_ids(...)` and `app.search_assets_count(...)`, run as their owner and apply the assets policy **by hand** (same company, branch scope through the asset's place, optional branch), reading the same session values (`app.company_id`, `app.scope_all`, `app.scope_paths`). They return only ids; the API then reads the rows again under row security, so a row the person may not see drops out a second time. Subqueries inside them are uncorrelated (`= ANY (ARRAY(SELECT ... LIMIT n))`) and `plan_cache_mode = force_custom_plan` is set; both were needed to keep multi-word searches fast. EXECUTE is granted to `app_api` only. If the assets policy ever changes, change these two functions with it.

**Indexes (trigram unless noted).** `assets.barcode_value`, `assets.current_epc` (partial), `users` name and email, `employees.full_name`, `devices` name and serial, `locations.code`, and `idx_assets_code_prefix` (b-tree for code prefix).

**Measured** on the dev database (106,807 assets): assets search 25–75 ms, two-word "bed dubai" about 265 ms, exact code or scan 3–4 ms, locations and devices 1–14 ms. Before the functions the same assets searches took 450–1,000 ms. A 1,000,000-asset run has **not** been done (see the plan's section 10, step 5).

**API.** `GET /api/search` (grouped, 5 per group, exact match first), `GET /api/search/page` (25 per page, 200 cap), `GET/POST/DELETE /api/search/recent`. 20 requests per second per person. Groups are shown only when the person holds the matching read permission. Money fields are never searched or returned.

## 21d. Two-step sign-in

Built to [plans/two_factor_implementation_plan.md](plans/two_factor_implementation_plan.md). Migrations 0056 and 0057.

**Columns.** `users.mfa_enabled`, `mfa_secret_enc` (AES-256-GCM) and `mfa_enrolled_at` already existed. New: `mfa_last_step` (the 30-second step of the last accepted code, so a code is good once), `mfa_failed_attempts`, `mfa_locked_until`, `mfa_last_used_at`, `mfa_key_id` (for key rotation later). `sessions.mfa_fresh_until` marks "a code was typed in the last 5 minutes", which risky actions require. `mfa_recovery_codes` is unchanged: 10 SHA-256 hashes per person, each used once. No new table, so row security is unchanged (`check:rls` passes).

**Rules in code** (`apps/api/src/lib/two-factor.ts`): wrong codes are counted and lock two-step sign-in after the company's limit; an accepted step cannot be reused; every refusal, lock, recovery use and change is written to the activity log (never the code or the secret) and the people concerned are notified (events `mfa_changed`, `mfa_recovery_used`, `mfa_recovery_low`, `mfa_locked`, `mfa_admin_change`, all required, added by 0057).

**Settings** (`companies.settings.security.web`, with history): `mfa` (`required_all`, `required_admins`, `optional`), `mfa_grace_days`, `mfa_window_steps`, `mfa_lockout_attempts`, `mfa_lockout_minutes`, `mfa_recovery_enabled`, `mfa_issuer` (the name shown in the phone app; empty means the company name). Defaults are in `lib/settings.ts`.

**Wrong codes on signed-in routes answer 422**, never 401: the browser client treats any 401 as an expired session.

**Local development only:** `MFA_REPEAT_OK_DOMAINS` (in `apps/api/.env`, default `company.example`) lets the seeded demo people reuse a code so automated tests can sign in many times a minute. It is ignored when `NODE_ENV=production`, and real people are never exempt. In production the API also refuses to start with the development secret keys.

## 22. Seed data

Loaded by migration for every new company:

- `permissions` (global) and `report_definitions` (global).
- System roles: Company Admin, Branch Manager, Auditor, Tagger, Finance, Viewer — with default `role_permissions`.
- `lookup_values`: asset_status (in_use, in_store, checked_out, under_repair, missing, disposed), condition (good, fair, damaged), and starter reasons for each reason list.
- `location_level_names`: 1 Building, 2 Floor, 3 Room, 4 Cabinet.
- `numbering_rules` for every `id_kind`.
- `notification_rules` for every event (in-app on).
- One `device_profiles` row ("Standard").
- Example `zpl_templates` flagged `is_example = true` until the final tag formats are supplied.

Synthetic data for local/staging only: `scripts/seed-synthetic.ts` (never production data in other environments).

---

## 23. Migration order

1. Extensions, schemas, roles, enum types, trigger functions.
2. `companies`, `files`, `users` (without FKs to later tables), `roles`, `permissions`, `role_permissions`.
3. `branches`, `location_level_names`, `locations`, `cost_centres`.
4. Masters: `tag_types`, `gl_accounts`, `categories`, `sub_categories`, `manufacturers`, `models`, `vendors`, `employees`, `custom_field_defs`, `lookup_values`.
5. `assets` and asset child tables; `import_batches`.
6. Tags and printing.
7. Devices, enrolment, releases, sync tables.
8. Audits and scanning; missing and watchlists.
9. Operations and approvals.
10. Sign-in tables (`sessions`, `refresh_tokens`, `invites`, `mfa_recovery_codes`, `password_resets`, `login_attempts`, `user_scopes`).
11. Reports, saved views, dashboard, notifications.
12. Settings, numbering, integrations, API keys, webhooks, restore requests.
13. `activity_log`, `activity_log_checks`, `settings_history`, summaries, views.
14. Late FKs (e.g. `users.employee_id`, `branches.location_root_id`, `audit_tasks.latest_session_id`).
15. RLS policies on every table, then grants per database role.
16. Partitions (current + 3 months), then seed data.

Every migration is forward-only, reviewed in a pull request, and run by `app_migrator` in CI — never by hand in production.

---

### Open items that change this schema

These are already listed in `docs/DECISIONS.md`; the tables above are ready for either answer.

| # | Item | Affects |
| --- | --- | --- |
| O3 | Multi-tenant product or dedicated build | Keeps `company_id` either way (a dedicated build has one company row) |
| O4 / O8 | Final ZPL formats per tag; EPC from asset code or factory-encoded | `zpl_templates`, `print_batch_items.epc_planned`, `epc_sequences` |
| O11 | Depreciation and ERP GL sync | `depreciation_runs`, `depreciation_entries`, `integrations` |
| O12 | Approval levels per action | `approval_rules` rows |
