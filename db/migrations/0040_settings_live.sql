-- ============================================================================
-- Migration 0040: Settings live (company short code, notification catalogue,
-- webhook pause, integration checks, restore approval, backup status,
-- retention, API-key lookup)
-- ============================================================================

-- A short code used in numbering patterns that contain {company}
ALTER TABLE app.companies ADD COLUMN short_code text CHECK (short_code IS NULL OR short_code ~ '^[A-Z0-9]{2,8}$');
CREATE UNIQUE INDEX uq_companies_short_code ON app.companies (short_code) WHERE short_code IS NOT NULL;

ALTER TABLE app.numbering_rules ADD CONSTRAINT chk_numbering_pattern CHECK (pattern LIKE '%{seq%' AND length(pattern) <= 60);

-- Settings are saved a section at a time; the section version catches two admins saving at once
ALTER TABLE app.settings_history ADD COLUMN version integer;

-- ---- Notification events the system really sends ----
CREATE TABLE app.notification_events (
  key text PRIMARY KEY,
  module text NOT NULL,
  label text NOT NULL,
  who text NOT NULL,
  sort_order smallint NOT NULL
);
GRANT SELECT ON app.notification_events TO app_api, app_worker, app_readonly;

INSERT INTO app.notification_events (key, module, label, who, sort_order) VALUES
  ('asset_missing', 'missing', 'An asset is marked missing', 'Branch managers of that branch', 10),
  ('watchlist_hit', 'missing', 'A watched asset is seen', 'People who watch it', 11),
  ('writeoff_requested', 'missing', 'A write-off waits for approval', 'Approvers for the step', 12),
  ('audit_submitted', 'audits', 'An audit result is waiting for review', 'Branch managers of that branch', 20),
  ('audit_rejected', 'audits', 'An audit result was sent back', 'The auditor', 21),
  ('transfer_requested', 'operations', 'A transfer waits for approval', 'Approvers for the step', 30),
  ('transfer_received', 'operations', 'A transfer was received', 'The sending branch', 31),
  ('checkout_overdue', 'operations', 'A check-out is overdue', 'The holder and branch managers', 32),
  ('checkout_damaged', 'operations', 'An asset came back damaged', 'Branch managers of that branch', 33),
  ('clearance_reminder', 'operations', 'A leaver still holds assets', 'Branch managers of that branch', 34),
  ('maintenance_due', 'operations', 'Maintenance is due', 'Branch managers of that branch', 35),
  ('disposal_requested', 'operations', 'A disposal waits for approval', 'Approvers for the step', 36),
  ('device_enrol_pending', 'devices', 'A handheld waits for approval', 'People who manage devices', 40),
  ('device_offline', 'devices', 'A handheld has been silent for a day', 'People who manage devices', 41),
  ('invite_accepted', 'users', 'An invited person joined', 'Whoever invited them', 50),
  ('user_reset_requested', 'users', 'Someone asked for a password reset', 'People who manage users', 51),
  ('report.ready', 'reports', 'A report you asked for is ready', 'The person who asked', 60);

INSERT INTO app.notification_rules (company_id, event_key, email, in_app, handheld)
SELECT c.id, e.key, false, true, false FROM app.companies c CROSS JOIN app.notification_events e
ON CONFLICT (company_id, event_key) DO NOTHING;

-- ---- Webhooks, integrations, restore ----
ALTER TABLE app.webhooks ADD COLUMN paused_at timestamptz, ADD COLUMN failure_since timestamptz, ADD COLUMN secret_shown_at timestamptz;
ALTER TABLE app.integrations ADD COLUMN last_check_ok boolean, ADD COLUMN last_check_message text;
ALTER TABLE app.restore_requests ADD COLUMN approved_by uuid REFERENCES app.users(id) ON DELETE RESTRICT, ADD COLUMN approved_at timestamptz, ADD COLUMN decision_note text;
ALTER TABLE app.restore_requests ADD CONSTRAINT chk_restore_second_person CHECK (approved_by IS NULL OR approved_by <> requested_by);

-- What the backup job last did. Written by the job; the page only reads it.
CREATE TABLE app.backup_status (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES app.companies(id) ON DELETE RESTRICT,
  finished_at timestamptz NOT NULL,
  ok boolean NOT NULL,
  size_bytes bigint CHECK (size_bytes IS NULL OR size_bytes >= 0),
  note text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_backup_status_company_time ON app.backup_status (company_id, finished_at DESC);
ALTER TABLE app.backup_status ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.backup_status FORCE ROW LEVEL SECURITY;
CREATE POLICY backup_status_tenant ON app.backup_status USING (company_id = app.current_company_id()) WITH CHECK (company_id = app.current_company_id());
GRANT SELECT, INSERT ON app.backup_status TO app_api, app_worker;
GRANT SELECT ON app.backup_status TO app_readonly;

-- ---- Keys are used by programs that are not signed in, so the company is not known yet ----
CREATE FUNCTION app.auth_find_api_key(p_key_hash text)
RETURNS TABLE (id uuid, company_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = app, pg_catalog
AS $$ SELECT k.id, k.company_id FROM app.api_keys k WHERE k.key_hash = p_key_hash $$;
REVOKE ALL ON FUNCTION app.auth_find_api_key(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.auth_find_api_key(text) TO app_api;

-- ---- Retention: old months of big append-only tables move to the archive schema ----
CREATE FUNCTION app.apply_retention(p_scan_months integer, p_activity_months integer, p_webhook_months integer)
RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = app, pg_catalog
AS $$
DECLARE
  r record;
  n integer := 0;
  v_tbl text;
  v_months integer;
  v_end date;
BEGIN
  FOR v_tbl, v_months IN SELECT * FROM (VALUES ('scan_reads', p_scan_months), ('activity_log', p_activity_months), ('webhook_deliveries', p_webhook_months)) AS t(a, b)
  LOOP
    FOR r IN
      SELECT c.relname, pg_get_expr(c.relpartbound, c.oid) AS bound
        FROM pg_inherits i JOIN pg_class c ON c.oid = i.inhrelid
       WHERE i.inhparent = format('app.%I', v_tbl)::regclass
    LOOP
      v_end := substring(r.bound FROM 'TO \(''([0-9-]+)')::date;
      IF v_end IS NOT NULL AND v_end <= (date_trunc('month', now() AT TIME ZONE 'UTC') - make_interval(months => v_months))::date THEN
        EXECUTE format('ALTER TABLE app.%I DETACH PARTITION app.%I', v_tbl, r.relname);
        EXECUTE format('ALTER TABLE app.%I SET SCHEMA archive', r.relname);
        n := n + 1;
      END IF;
    END LOOP;
  END LOOP;
  RETURN n;
END
$$;
REVOKE ALL ON FUNCTION app.apply_retention(integer, integer, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.apply_retention(integer, integer, integer) TO app_api, app_worker;

-- ---- Asset IDs now come from the numbering rule: put its counter above every existing code ----
UPDATE app.numbering_rules n
   SET next_value = GREATEST(n.next_value, COALESCE((SELECT max(substring(a.asset_code FROM '^AST-([0-9]+)$')::bigint) + 1 FROM app.assets a WHERE a.asset_code ~ '^AST-[0-9]+$'), 1))
 WHERE n.id_kind = 'asset' AND n.branch_id IS NULL;
