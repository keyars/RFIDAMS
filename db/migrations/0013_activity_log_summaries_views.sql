-- ============================================================================
-- Migration 0013: activity_log (tamper-evident), activity_log_checks, settings_history,
--                 summary tables, pgboss.job placeholder, job_status & live_scan_sessions views
-- Reference: docs/DATABASE.md §16.8, §17.1–17.2, §18, §23 (step 13)
-- ============================================================================

-- 16.8 settings_history (append-only)
CREATE TABLE app.settings_history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES app.companies(id) ON DELETE RESTRICT,
  section text NOT NULL CHECK (section IN ('company', 'numbering', 'audit_rules', 'security', 'notifications', 'integrations', 'data')),
  before jsonb NOT NULL,
  after jsonb NOT NULL,
  changed_by uuid NOT NULL REFERENCES app.users(id) ON DELETE RESTRICT,
  changed_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX idx_settings_history_company_time ON app.settings_history (company_id, changed_at DESC);

CREATE TRIGGER trg_settings_history_append_only
  BEFORE UPDATE OR DELETE ON app.settings_history
  FOR EACH ROW EXECUTE FUNCTION app.deny_update_delete();

-- Internal concurrency-safe chain state for activity_log per-company sequence & prev_hash
CREATE TABLE app.activity_log_chain_state (
  company_id uuid PRIMARY KEY REFERENCES app.companies(id) ON DELETE RESTRICT,
  last_seq bigint NOT NULL DEFAULT 0,
  last_hash char(64) NOT NULL DEFAULT repeat('0', 64)
);

-- 17.1 activity_log (append-only, partitioned by month on occurred_at, hash-chained)
CREATE TABLE app.activity_log (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  seq bigint NOT NULL,
  company_id uuid NOT NULL REFERENCES app.companies(id) ON DELETE RESTRICT,
  occurred_at timestamptz NOT NULL DEFAULT now(),
  actor_user_id uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  actor_device_id uuid REFERENCES app.devices(id) ON DELETE RESTRICT,
  actor_api_key_id uuid REFERENCES app.api_keys(id) ON DELETE RESTRICT,
  ip inet,
  category text NOT NULL CHECK (category IN ('data', 'security', 'export', 'sign_in', 'device', 'settings')),
  module text NOT NULL,
  action text NOT NULL,
  entity_type text,
  entity_id uuid,
  branch_id uuid REFERENCES app.branches(id) ON DELETE RESTRICT,
  summary text NOT NULL,
  before jsonb,
  after jsonb,
  request_id text,
  prev_hash char(64) NOT NULL,
  hash char(64) NOT NULL,
  PRIMARY KEY (id, occurred_at),
  UNIQUE (company_id, seq, occurred_at)
) PARTITION BY RANGE (occurred_at);

CREATE INDEX idx_activity_log_company_occurred ON app.activity_log (company_id, occurred_at DESC);
CREATE INDEX idx_activity_log_company_seq ON app.activity_log (company_id, seq DESC);
CREATE INDEX idx_activity_log_company_category ON app.activity_log (company_id, category, occurred_at DESC);
CREATE INDEX idx_activity_log_company_entity ON app.activity_log (company_id, entity_type, entity_id);

CREATE TRIGGER trg_activity_log_chain_hash
  BEFORE INSERT ON app.activity_log
  FOR EACH ROW EXECUTE FUNCTION app.activity_chain_hash();

CREATE TRIGGER trg_activity_log_append_only
  BEFORE UPDATE OR DELETE ON app.activity_log
  FOR EACH ROW EXECUTE FUNCTION app.deny_update_delete();

-- 17.2 activity_log_checks (append-only)
CREATE TABLE app.activity_log_checks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES app.companies(id) ON DELETE RESTRICT,
  checked_at timestamptz NOT NULL DEFAULT now(),
  from_seq bigint NOT NULL,
  to_seq bigint NOT NULL,
  ok boolean NOT NULL,
  problem text CHECK (problem IS NULL OR problem IN ('gap', 'hash_mismatch'))
);

CREATE INDEX idx_activity_log_checks_company_time ON app.activity_log_checks (company_id, checked_at DESC);

CREATE TRIGGER trg_activity_log_checks_append_only
  BEFORE UPDATE OR DELETE ON app.activity_log_checks
  FOR EACH ROW EXECUTE FUNCTION app.deny_update_delete();

-- Nightly chain verification helper function: verifies no seq gaps & every SHA-256 hash matches
CREATE OR REPLACE FUNCTION app.verify_activity_log_chain(p_company_id uuid)
RETURNS app.activity_log_checks
LANGUAGE plpgsql AS $$
DECLARE
  v_rec record;
  v_expected_seq bigint := 1;
  v_expected_prev char(64) := repeat('0', 64);
  v_canonical text;
  v_computed char(64);
  v_from_seq bigint := 0;
  v_to_seq bigint := 0;
  v_ok boolean := true;
  v_problem text := NULL;
  v_result app.activity_log_checks;
BEGIN
  FOR v_rec IN
    SELECT *
      FROM app.activity_log
     WHERE company_id = p_company_id
     ORDER BY seq ASC
  LOOP
    IF v_from_seq = 0 THEN
      v_from_seq := v_rec.seq;
    END IF;
    v_to_seq := v_rec.seq;

    IF v_rec.seq <> v_expected_seq THEN
      v_ok := false;
      v_problem := 'gap';
      EXIT;
    END IF;

    IF v_rec.prev_hash <> v_expected_prev THEN
      v_ok := false;
      v_problem := 'hash_mismatch';
      EXIT;
    END IF;

    v_canonical := concat_ws(
      '|',
      v_rec.prev_hash,
      v_rec.company_id::text,
      v_rec.seq::text,
      to_char(v_rec.occurred_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
      COALESCE(v_rec.actor_user_id::text, ''),
      COALESCE(v_rec.actor_device_id::text, ''),
      COALESCE(v_rec.actor_api_key_id::text, ''),
      v_rec.category,
      v_rec.module,
      v_rec.action,
      COALESCE(v_rec.entity_type, ''),
      COALESCE(v_rec.entity_id::text, ''),
      v_rec.summary,
      COALESCE(v_rec.before::text, ''),
      COALESCE(v_rec.after::text, '')
    );

    v_computed := encode(digest(v_canonical, 'sha256'), 'hex');
    IF v_computed <> v_rec.hash THEN
      v_ok := false;
      v_problem := 'hash_mismatch';
      EXIT;
    END IF;

    v_expected_seq := v_rec.seq + 1;
    v_expected_prev := v_rec.hash;
  END LOOP;

  INSERT INTO app.activity_log_checks (company_id, from_seq, to_seq, ok, problem)
  VALUES (p_company_id, v_from_seq, v_to_seq, v_ok, v_problem)
  RETURNING * INTO v_result;

  RETURN v_result;
END;
$$;

-- 18. Summaries
CREATE TABLE app.summary_location_counts (
  location_id uuid PRIMARY KEY REFERENCES app.locations(id) ON DELETE CASCADE,
  company_id uuid NOT NULL REFERENCES app.companies(id) ON DELETE RESTRICT,
  expected integer NOT NULL DEFAULT 0,
  tagged integer NOT NULL DEFAULT 0,
  not_tagged integer NOT NULL DEFAULT 0,
  missing integer NOT NULL DEFAULT 0,
  last_audit_found_pct numeric(5,2),
  refreshed_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX idx_summary_location_counts_company ON app.summary_location_counts (company_id);

CREATE TABLE app.summary_dashboard (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES app.companies(id) ON DELETE RESTRICT,
  branch_id uuid REFERENCES app.branches(id) ON DELETE RESTRICT,
  metric_key text NOT NULL,
  period text NOT NULL,
  value jsonb NOT NULL,
  refreshed_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX uq_summary_dashboard_branch
  ON app.summary_dashboard (company_id, branch_id, metric_key, period)
  WHERE branch_id IS NOT NULL;

CREATE UNIQUE INDEX uq_summary_dashboard_company
  ON app.summary_dashboard (company_id, metric_key, period)
  WHERE branch_id IS NULL;

CREATE TABLE app.summary_audit_daily (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES app.companies(id) ON DELETE RESTRICT,
  branch_id uuid REFERENCES app.branches(id) ON DELETE RESTRICT,
  day date NOT NULL,
  found integer NOT NULL DEFAULT 0,
  missing integer NOT NULL DEFAULT 0,
  sessions integer NOT NULL DEFAULT 0
);

CREATE UNIQUE INDEX uq_summary_audit_daily_branch
  ON app.summary_audit_daily (company_id, branch_id, day)
  WHERE branch_id IS NOT NULL;

CREATE UNIQUE INDEX uq_summary_audit_daily_company
  ON app.summary_audit_daily (company_id, day)
  WHERE branch_id IS NULL;

-- 18. pg-boss compatible job table placeholder + client-facing views
CREATE TABLE IF NOT EXISTS pgboss.job (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  data jsonb NOT NULL DEFAULT '{}'::jsonb,
  state text NOT NULL DEFAULT 'created',
  output jsonb,
  created_on timestamptz NOT NULL DEFAULT now(),
  started_on timestamptz,
  completed_on timestamptz
);

CREATE OR REPLACE VIEW app.job_status
WITH (security_barrier = true) AS
SELECT
  j.id,
  j.name AS type,
  COALESCE((j.output ->> 'progress_pct')::smallint, CASE WHEN j.state = 'completed' THEN 100 ELSE 0 END) AS progress_pct,
  j.state,
  NULLIF(j.output ->> 'result_file_id', '')::uuid AS result_file_id,
  NULLIF(j.data ->> 'created_by', '')::uuid AS created_by,
  NULLIF(j.data ->> 'company_id', '')::uuid AS company_id,
  j.created_on,
  j.completed_on
FROM pgboss.job j
WHERE NULLIF(j.data ->> 'company_id', '')::uuid = app.current_company_id();

CREATE OR REPLACE VIEW app.live_scan_sessions
WITH (security_invoker = true) AS
SELECT *
FROM app.scan_sessions
WHERE status IN ('scanning', 'paused');
