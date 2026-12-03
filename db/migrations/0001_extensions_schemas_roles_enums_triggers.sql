-- ============================================================================
-- Migration 0001: Extensions, schemas, roles, enum types, and trigger functions
-- Reference: docs/DATABASE.md §1.3, §2, §3, §23 (step 1)
-- ============================================================================

-- 1. Extensions
CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS ltree;
CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE EXTENSION IF NOT EXISTS citext;
CREATE EXTENSION IF NOT EXISTS btree_gist;

-- 2. Schemas
CREATE SCHEMA IF NOT EXISTS app;
CREATE SCHEMA IF NOT EXISTS pgboss;
CREATE SCHEMA IF NOT EXISTS archive;

-- 3. Database roles (idempotent; NOBYPASSRLS enforced on all runtime roles)
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_api') THEN
    CREATE ROLE app_api NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_worker') THEN
    CREATE ROLE app_worker NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_migrator') THEN
    CREATE ROLE app_migrator NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_readonly') THEN
    CREATE ROLE app_readonly NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
  END IF;
END
$$;

-- Close app / pgboss / archive to PUBLIC and Supabase client roles if present
REVOKE ALL ON SCHEMA app FROM PUBLIC;
REVOKE ALL ON SCHEMA pgboss FROM PUBLIC;
REVOKE ALL ON SCHEMA archive FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON SCHEMA app FROM anon;
    REVOKE ALL ON SCHEMA pgboss FROM anon;
    REVOKE ALL ON SCHEMA archive FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON SCHEMA app FROM authenticated;
    REVOKE ALL ON SCHEMA pgboss FROM authenticated;
    REVOKE ALL ON SCHEMA archive FROM authenticated;
  END IF;
END
$$;

-- 4. Enum types in schema app (docs/DATABASE.md §3 — all 55 enums)
CREATE TYPE app.location_type AS ENUM (
  'department', 'building', 'floor', 'room', 'rack', 'shelf', 'cabinet', 'store', 'yard', 'other'
);

CREATE TYPE app.depreciation_method AS ENUM (
  'none', 'straight_line', 'declining_balance'
);

CREATE TYPE app.gl_account_type AS ENUM (
  'asset', 'accumulated_depreciation', 'depreciation_expense', 'disposal'
);

CREATE TYPE app.custom_field_type AS ENUM (
  'text', 'number', 'date', 'dropdown', 'boolean', 'file'
);

CREATE TYPE app.custom_field_scope AS ENUM (
  'category', 'sub_category'
);

CREATE TYPE app.tag_surface AS ENUM (
  'on_metal', 'label', 'hard_tag', 'cable_tie', 'laundry', 'high_temp', 'other'
);

CREATE TYPE app.tag_state AS ENUM (
  'not_tagged', 'printed', 'tagged', 'verified', 'voided'
);

CREATE TYPE app.asset_tag_state AS ENUM (
  'active', 'replaced', 'voided'
);

CREATE TYPE app.tag_bind_method AS ENUM (
  'batch_confirm', 'scan_to_bind', 'range_assign', 'guided_queue', 'write_in_field'
);

CREATE TYPE app.asset_event_type AS ENUM (
  'created', 'updated', 'moved', 'status_changed', 'custodian_changed',
  'tag_bound', 'tag_replaced', 'tag_damaged_reported',
  'audited_found', 'audited_missing', 'audited_misplaced', 'recovered',
  'checked_out', 'checked_in', 'transfer_dispatched', 'transfer_received',
  'maintenance', 'issue_reported', 'disposal_requested', 'disposed', 'written_off'
);

CREATE TYPE app.file_scan_status AS ENUM (
  'pending', 'clean', 'infected'
);

CREATE TYPE app.import_kind AS ENUM (
  'assets', 'locations', 'categories', 'sub_categories', 'manufacturers',
  'models', 'vendors', 'employees', 'gl_accounts', 'cost_centres'
);

CREATE TYPE app.job_state AS ENUM (
  'queued', 'running', 'completed', 'failed', 'cancelled', 'expired'
);

CREATE TYPE app.print_batch_status AS ENUM (
  'queued', 'generating', 'ready', 'failed', 'voided'
);

CREATE TYPE app.print_item_state AS ENUM (
  'printed', 'applied', 'voided'
);

CREATE TYPE app.tagging_job_status AS ENUM (
  'open', 'in_progress', 'completed', 'cancelled'
);

CREATE TYPE app.audit_plan_type AS ENUM (
  'cycle_count', 'scheduled', 'full', 'spot'
);

CREATE TYPE app.audit_weighting AS ENUM (
  'none', 'value', 'category_risk'
);

CREATE TYPE app.audit_task_status AS ENUM (
  'not_started', 'in_progress', 'to_review', 'approved', 're_audit', 'cancelled'
);

CREATE TYPE app.scan_purpose AS ENUM (
  'audit', 'assign_tags', 'lookup', 'find', 'write_tag'
);

CREATE TYPE app.scan_session_status AS ENUM (
  'scanning', 'paused', 'finished', 'submitted', 'approved', 'rejected', 'abandoned'
);

CREATE TYPE app.read_classification AS ENUM (
  'found', 'missing', 'unknown', 'not_assigned', 'misplaced', 'found_from_lost', 'location_tag'
);

CREATE TYPE app.audit_result AS ENUM (
  'found', 'missing', 'misplaced', 'unknown', 'found_from_lost'
);

CREATE TYPE app.audit_action AS ENUM (
  'none', 'moved_here', 'flagged_to_move', 'reported_missing',
  'sent_for_review', 'registered', 'marked_recovered'
);

CREATE TYPE app.missing_status AS ENUM (
  'missing', 'watching', 'recovered', 'write_off_requested', 'written_off'
);

CREATE TYPE app.recovery_method AS ENUM (
  'audit_scan', 'lookup_scan', 'watchlist_hit', 'transfer_receive', 'manual'
);

CREATE TYPE app.movement_source AS ENUM (
  'mobile_move', 'audit_move_here', 'transfer_receive', 'checkin', 'data_correction', 'import'
);

CREATE TYPE app.transfer_status AS ENUM (
  'requested', 'approved', 'dispatched', 'in_transit', 'received', 'partially_received', 'cancelled'
);

CREATE TYPE app.transfer_item_result AS ENUM (
  'pending', 'received', 'missing', 'extra', 'damaged'
);

CREATE TYPE app.checkout_status AS ENUM (
  'checked_out', 'returned', 'overdue', 'lost'
);

CREATE TYPE app.maintenance_target AS ENUM (
  'category', 'sub_category', 'asset'
);

CREATE TYPE app.maintenance_kind AS ENUM (
  'preventive', 'corrective', 'calibration', 'inspection', 'amc_visit'
);

CREATE TYPE app.disposal_method AS ENUM (
  'sale', 'scrap', 'donate', 'write_off', 'other'
);

CREATE TYPE app.disposal_status AS ENUM (
  'draft', 'pending_approval', 'approved', 'rejected', 'completed', 'cancelled'
);

CREATE TYPE app.approval_entity AS ENUM (
  'disposal', 'write_off', 'transfer', 'audit_session', 'restore_request', 'device_wipe'
);

CREATE TYPE app.approval_decision AS ENUM (
  'pending', 'approved', 'rejected', 'skipped'
);

CREATE TYPE app.issue_type AS ENUM (
  'damaged', 'wrong_location', 'label_missing', 'tag_damaged', 'other'
);

CREATE TYPE app.issue_status AS ENUM (
  'open', 'in_progress', 'resolved', 'dismissed'
);

CREATE TYPE app.user_status AS ENUM (
  'invited', 'active', 'locked', 'disabled'
);

CREATE TYPE app.sign_in_client AS ENUM (
  'web', 'handheld', 'both'
);

CREATE TYPE app.session_client AS ENUM (
  'web', 'handheld'
);

CREATE TYPE app.data_scope AS ENUM (
  'all_branches', 'own_branches', 'own_locations'
);

CREATE TYPE app.invite_status AS ENUM (
  'pending', 'accepted', 'expired', 'revoked'
);

CREATE TYPE app.device_status AS ENUM (
  'pending_approval', 'active', 'disabled', 'wiped'
);

CREATE TYPE app.enrol_code_status AS ENUM (
  'active', 'used', 'expired', 'cancelled'
);

CREATE TYPE app.release_status AS ENUM (
  'draft', 'rolling_out', 'paused', 'released', 'withdrawn'
);

CREATE TYPE app.sync_direction AS ENUM (
  'down', 'up'
);

CREATE TYPE app.sync_batch_status AS ENUM (
  'received', 'applied', 'partially_applied', 'rejected'
);

CREATE TYPE app.conflict_resolution AS ENUM (
  'server_wins', 'client_wins', 'merged', 'manual'
);

CREATE TYPE app.export_format AS ENUM (
  'xlsx', 'pdf', 'csv', 'json', 'zpl'
);

CREATE TYPE app.schedule_frequency AS ENUM (
  'daily', 'weekly', 'monthly', 'quarterly'
);

CREATE TYPE app.notification_channel AS ENUM (
  'email', 'in_app', 'handheld'
);

CREATE TYPE app.webhook_delivery_status AS ENUM (
  'pending', 'delivered', 'failed', 'given_up'
);

CREATE TYPE app.restore_status AS ENUM (
  'requested', 'approved', 'rejected', 'running', 'completed', 'failed'
);

CREATE TYPE app.id_kind AS ENUM (
  'asset', 'transfer', 'print_batch', 'audit_plan', 'audit_session',
  'disposal', 'checkout', 'maintenance', 'issue', 'tagging_job'
);

-- 5. RLS session context helper functions (fail-closed)
CREATE OR REPLACE FUNCTION app.current_company_id() RETURNS uuid
LANGUAGE sql STABLE AS $$
  SELECT NULLIF(current_setting('app.company_id', true), '')::uuid;
$$;

CREATE OR REPLACE FUNCTION app.current_scope_all() RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT COALESCE(current_setting('app.scope_all', true), 'false') = 'true';
$$;

CREATE OR REPLACE FUNCTION app.current_scope_paths() RETURNS ltree[]
LANGUAGE sql STABLE AS $$
  SELECT CASE
    WHEN COALESCE(current_setting('app.scope_paths', true), '') = '' THEN ARRAY[]::ltree[]
    ELSE string_to_array(current_setting('app.scope_paths', true), ',')::ltree[]
  END;
$$;

CREATE OR REPLACE FUNCTION app.location_ltree_label(p_id uuid) RETURNS ltree
LANGUAGE sql IMMUTABLE STRICT AS $$
  SELECT ('l_' || replace(p_id::text, '-', ''))::ltree;
$$;

-- 6. Standard trigger functions (docs/DATABASE.md §1.3)

-- 6a. set_updated_at(): bumps updated_at and version on every update
CREATE OR REPLACE FUNCTION app.set_updated_at() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  NEW.updated_at := now();
  NEW.version := OLD.version + 1;
  RETURN NEW;
END;
$$;

-- 6b. deny_update_delete(): enforces append-only immutability
CREATE OR REPLACE FUNCTION app.deny_update_delete() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Table %.% is append-only: % is not permitted',
    TG_TABLE_SCHEMA, TG_TABLE_NAME, TG_OP
    USING ERRCODE = 'insufficient_privilege';
END;
$$;

-- 6c. init_location_path(): computes ltree path and depth on location insert
CREATE OR REPLACE FUNCTION app.init_location_path() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  v_parent_path ltree;
  v_parent_depth smallint;
  v_self ltree;
BEGIN
  IF NEW.id IS NULL THEN
    NEW.id := gen_random_uuid();
  END IF;

  v_self := app.location_ltree_label(NEW.id);

  IF NEW.parent_id IS NULL THEN
    NEW.path := v_self;
    NEW.depth := 1;
  ELSE
    SELECT path, depth
      INTO v_parent_path, v_parent_depth
      FROM app.locations
     WHERE id = NEW.parent_id
       AND company_id = NEW.company_id;

    IF v_parent_path IS NULL THEN
      RAISE EXCEPTION 'Parent location % not found in company %', NEW.parent_id, NEW.company_id
        USING ERRCODE = 'foreign_key_violation';
    END IF;

    NEW.path := v_parent_path || v_self;
    NEW.depth := v_parent_depth + 1;
  END IF;

  RETURN NEW;
END;
$$;

-- 6d. rewrite_location_paths(): rewrites subtree paths + assets.location_path on parent_id move
CREATE OR REPLACE FUNCTION app.rewrite_location_paths() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  v_parent_path ltree;
  v_new_prefix ltree;
  v_old_level integer;
BEGIN
  IF pg_trigger_depth() > 1 THEN
    RETURN NEW;
  END IF;

  IF NEW.parent_id IS NOT DISTINCT FROM OLD.parent_id THEN
    RETURN NEW;
  END IF;

  IF NEW.parent_id IS NULL THEN
    v_new_prefix := app.location_ltree_label(NEW.id);
  ELSE
    SELECT path INTO v_parent_path
      FROM app.locations
     WHERE id = NEW.parent_id
       AND company_id = NEW.company_id;

    IF v_parent_path IS NULL THEN
      RAISE EXCEPTION 'Parent location % not found in company %', NEW.parent_id, NEW.company_id
        USING ERRCODE = 'foreign_key_violation';
    END IF;

    IF v_parent_path <@ OLD.path THEN
      RAISE EXCEPTION 'Cannot move location % into its own descendant %', NEW.id, NEW.parent_id
        USING ERRCODE = 'check_violation';
    END IF;

    v_new_prefix := v_parent_path || app.location_ltree_label(NEW.id);
  END IF;

  v_old_level := nlevel(OLD.path);

  -- Rewrite moved node and all descendants in one statement
  UPDATE app.locations
     SET path = CASE
                  WHEN id = NEW.id THEN v_new_prefix
                  ELSE v_new_prefix || subpath(path, v_old_level)
                END,
         depth = CASE
                  WHEN id = NEW.id THEN nlevel(v_new_prefix)::smallint
                  ELSE nlevel(v_new_prefix || subpath(path, v_old_level))::smallint
                END
   WHERE company_id = NEW.company_id
     AND path <@ OLD.path;

  -- Rewrite assets.location_path for all assets in moved subtree
  UPDATE app.assets a
     SET location_path = l.path
    FROM app.locations l
   WHERE a.company_id = NEW.company_id
     AND l.company_id = NEW.company_id
     AND a.location_id = l.id
     AND l.path <@ v_new_prefix;

  -- Keep active audit_tasks.location_path aligned
  UPDATE app.audit_tasks t
     SET location_path = l.path
    FROM app.locations l
   WHERE t.company_id = NEW.company_id
     AND l.company_id = NEW.company_id
     AND t.location_id = l.id
     AND l.path <@ v_new_prefix
     AND t.status IN ('not_started', 'in_progress', 'to_review');

  RETURN NEW;
END;
$$;

-- 6e. sync_asset_location_path(): copies locations.path into assets.location_path (also usable on audit_tasks/scan_sessions)
CREATE OR REPLACE FUNCTION app.sync_asset_location_path() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  v_path ltree;
BEGIN
  SELECT path INTO v_path
    FROM app.locations
   WHERE id = NEW.location_id
     AND company_id = NEW.company_id;

  IF v_path IS NULL THEN
    RAISE EXCEPTION 'Location % not found in company %', NEW.location_id, NEW.company_id
      USING ERRCODE = 'foreign_key_violation';
  END IF;

  NEW.location_path := v_path;
  RETURN NEW;
END;
$$;

-- 6f. approver_not_requester(): enforces two-person rule on approvals
CREATE OR REPLACE FUNCTION app.approver_not_requester() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.approver_user_id IS NOT NULL
     AND NEW.decision IN ('approved', 'rejected')
     AND NEW.approver_user_id = NEW.requested_by THEN
    RAISE EXCEPTION 'Two-person rule violation: approver (%) cannot decide on their own request',
      NEW.approver_user_id
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

-- 6g. activity_chain_hash(): assigns monotonic per-company seq, prev_hash, and SHA-256 hash
CREATE OR REPLACE FUNCTION app.activity_chain_hash() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  v_last_seq bigint;
  v_last_hash char(64);
  v_canonical text;
BEGIN
  IF NEW.id IS NULL THEN
    NEW.id := gen_random_uuid();
  END IF;
  IF NEW.occurred_at IS NULL THEN
    NEW.occurred_at := now();
  END IF;

  -- Lock per-company chain state row so concurrent inserts remain strictly ordered & gap-free
  INSERT INTO app.activity_log_chain_state (company_id, last_seq, last_hash)
  VALUES (NEW.company_id, 0, repeat('0', 64))
  ON CONFLICT (company_id) DO NOTHING;

  SELECT last_seq, last_hash
    INTO v_last_seq, v_last_hash
    FROM app.activity_log_chain_state
   WHERE company_id = NEW.company_id
     FOR UPDATE;

  NEW.seq := v_last_seq + 1;
  NEW.prev_hash := v_last_hash;

  v_canonical := concat_ws(
    '|',
    NEW.prev_hash,
    NEW.company_id::text,
    NEW.seq::text,
    to_char(NEW.occurred_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
    COALESCE(NEW.actor_user_id::text, ''),
    COALESCE(NEW.actor_device_id::text, ''),
    COALESCE(NEW.actor_api_key_id::text, ''),
    NEW.category,
    NEW.module,
    NEW.action,
    COALESCE(NEW.entity_type, ''),
    COALESCE(NEW.entity_id::text, ''),
    NEW.summary,
    COALESCE(NEW.before::text, ''),
    COALESCE(NEW.after::text, '')
  );

  NEW.hash := encode(digest(v_canonical, 'sha256'), 'hex');

  UPDATE app.activity_log_chain_state
     SET last_seq = NEW.seq,
         last_hash = NEW.hash
   WHERE company_id = NEW.company_id;

  RETURN NEW;
END;
$$;
