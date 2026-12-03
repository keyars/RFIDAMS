-- ============================================================================
-- Migration 0008: Audits, scan sessions/reads/results, unknown tags, missing & watchlists
-- Reference: docs/DATABASE.md §8.1–8.6, §9.1–9.3, §23 (step 8)
-- ============================================================================

-- 8.1 audit_plans (std, soft)
CREATE TABLE app.audit_plans (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES app.companies(id) ON DELETE RESTRICT,
  plan_code text NOT NULL,
  name text NOT NULL,
  type app.audit_plan_type NOT NULL,
  location_scope ltree[] NOT NULL,
  category_scope uuid[] NOT NULL DEFAULT '{}',
  cover_every_days integer CHECK (cover_every_days IS NULL OR cover_every_days > 0),
  weighting app.audit_weighting NOT NULL DEFAULT 'none',
  working_days smallint[] NOT NULL DEFAULT '{1,2,3,4,5}',
  split_large_locations boolean NOT NULL DEFAULT false,
  split_threshold integer CHECK (split_threshold IS NULL OR split_threshold > 0),
  requires_approval boolean NOT NULL DEFAULT true,
  tolerance_pct numeric(5,2) CHECK (tolerance_pct IS NULL OR (tolerance_pct >= 0 AND tolerance_pct <= 100)),
  freeze_moves boolean NOT NULL DEFAULT false,
  default_assignee_user_id uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  default_assignee_team text,
  starts_on date NOT NULL,
  ends_on date,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  updated_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  version integer NOT NULL DEFAULT 1,
  UNIQUE (company_id, plan_code)
);

CREATE TRIGGER trg_audit_plans_updated_at
  BEFORE UPDATE ON app.audit_plans
  FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();

-- 8.2 audit_tasks (std; latest_session_id FK added in migration 0014)
CREATE TABLE app.audit_tasks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES app.companies(id) ON DELETE RESTRICT,
  plan_id uuid REFERENCES app.audit_plans(id) ON DELETE RESTRICT,
  location_id uuid NOT NULL REFERENCES app.locations(id) ON DELETE RESTRICT,
  location_path ltree NOT NULL,
  due_date date NOT NULL,
  assigned_user_id uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  assigned_team text,
  assigned_device_id uuid REFERENCES app.devices(id) ON DELETE RESTRICT,
  expected_count integer NOT NULL DEFAULT 0 CHECK (expected_count >= 0),
  status app.audit_task_status NOT NULL DEFAULT 'not_started',
  latest_session_id uuid,
  progress_pct numeric(5,2) NOT NULL DEFAULT 0 CHECK (progress_pct BETWEEN 0 AND 100),
  started_at timestamptz,
  submitted_at timestamptz,
  approved_at timestamptz,
  re_audit_of_task_id uuid REFERENCES app.audit_tasks(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  updated_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  version integer NOT NULL DEFAULT 1
);

CREATE INDEX idx_audit_tasks_company_due_status ON app.audit_tasks (company_id, due_date, status);
CREATE INDEX idx_audit_tasks_company_assignee_status ON app.audit_tasks (company_id, assigned_user_id, status);
CREATE INDEX idx_audit_tasks_location_path_gist ON app.audit_tasks USING gist (location_path);

CREATE TRIGGER trg_audit_tasks_sync_location_path
  BEFORE INSERT OR UPDATE OF location_id ON app.audit_tasks
  FOR EACH ROW EXECUTE FUNCTION app.sync_asset_location_path();

CREATE TRIGGER trg_audit_tasks_updated_at
  BEFORE UPDATE ON app.audit_tasks
  FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();

-- 8.3 scan_sessions (std; created by handheld via API; no self-approval check)
CREATE TABLE app.scan_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES app.companies(id) ON DELETE RESTRICT,
  session_code text NOT NULL,
  purpose app.scan_purpose NOT NULL,
  audit_task_id uuid REFERENCES app.audit_tasks(id) ON DELETE RESTRICT,
  tagging_job_id uuid REFERENCES app.tagging_jobs(id) ON DELETE RESTRICT,
  location_id uuid NOT NULL REFERENCES app.locations(id) ON DELETE RESTRICT,
  location_path ltree NOT NULL,
  location_chosen_by text NOT NULL DEFAULT 'list' CHECK (location_chosen_by IN ('list', 'search', 'location_tag_scan')),
  started_by uuid NOT NULL REFERENCES app.users(id) ON DELETE RESTRICT,
  device_id uuid NOT NULL REFERENCES app.devices(id) ON DELETE RESTRICT,
  rfid_power_dbm smallint CHECK (rfid_power_dbm IS NULL OR rfid_power_dbm BETWEEN 5 AND 30),
  read_mode text NOT NULL DEFAULT 'continuous' CHECK (read_mode IN ('continuous', 'single')),
  status app.scan_session_status NOT NULL DEFAULT 'scanning',
  started_at timestamptz NOT NULL,
  finished_at timestamptz,
  submitted_at timestamptz,
  duration_seconds integer CHECK (duration_seconds IS NULL OR duration_seconds >= 0),
  expected_count integer NOT NULL DEFAULT 0 CHECK (expected_count >= 0),
  found_count integer NOT NULL DEFAULT 0 CHECK (found_count >= 0),
  missing_count integer NOT NULL DEFAULT 0 CHECK (missing_count >= 0),
  unknown_count integer NOT NULL DEFAULT 0 CHECK (unknown_count >= 0),
  not_assigned_count integer NOT NULL DEFAULT 0 CHECK (not_assigned_count >= 0),
  misplaced_count integer NOT NULL DEFAULT 0 CHECK (misplaced_count >= 0),
  found_from_lost_count integer NOT NULL DEFAULT 0 CHECK (found_from_lost_count >= 0),
  location_tag_count integer NOT NULL DEFAULT 0 CHECK (location_tag_count >= 0),
  tags_read_count integer NOT NULL DEFAULT 0 CHECK (tags_read_count >= 0),
  total_reads integer NOT NULL DEFAULT 0 CHECK (total_reads >= 0),
  assigned_count integer NOT NULL DEFAULT 0 CHECK (assigned_count >= 0),
  skipped_count integer NOT NULL DEFAULT 0 CHECK (skipped_count >= 0),
  problem_count integer NOT NULL DEFAULT 0 CHECK (problem_count >= 0),
  found_pct numeric(5,2) NOT NULL DEFAULT 0 CHECK (found_pct BETWEEN 0 AND 100),
  reviewer_note text,
  signature_file_id uuid REFERENCES app.files(id) ON DELETE RESTRICT,
  reviewed_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  reviewed_at timestamptz,
  review_comment text,
  client_session_id uuid NOT NULL,
  app_version text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  updated_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  version integer NOT NULL DEFAULT 1,
  UNIQUE (company_id, session_code),
  UNIQUE (company_id, client_session_id),
  CONSTRAINT chk_scan_sessions_no_self_review CHECK (reviewed_by IS NULL OR reviewed_by <> started_by),
  CONSTRAINT chk_scan_sessions_reject_comment CHECK (status <> 'rejected' OR (review_comment IS NOT NULL AND length(trim(review_comment)) > 0))
);

CREATE INDEX idx_scan_sessions_company_loc_started ON app.scan_sessions (company_id, location_id, started_at DESC);
CREATE INDEX idx_scan_sessions_company_status ON app.scan_sessions (company_id, status);
CREATE INDEX idx_scan_sessions_company_device_started ON app.scan_sessions (company_id, device_id, started_at DESC);
CREATE INDEX idx_scan_sessions_location_path_gist ON app.scan_sessions USING gist (location_path);

CREATE TRIGGER trg_scan_sessions_sync_location_path
  BEFORE INSERT OR UPDATE OF location_id ON app.scan_sessions
  FOR EACH ROW EXECUTE FUNCTION app.sync_asset_location_path();

CREATE TRIGGER trg_scan_sessions_updated_at
  BEFORE UPDATE ON app.scan_sessions
  FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();

-- 8.4 scan_reads (append-only, partitioned by month on first_seen_at)
CREATE TABLE app.scan_reads (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES app.companies(id) ON DELETE RESTRICT,
  session_id uuid NOT NULL REFERENCES app.scan_sessions(id) ON DELETE RESTRICT,
  epc text NOT NULL,
  tid text,
  barcode_value text,
  asset_id uuid REFERENCES app.assets(id) ON DELETE RESTRICT,
  location_tag_id uuid REFERENCES app.locations(id) ON DELETE RESTRICT,
  classification app.read_classification NOT NULL,
  rssi_best smallint,
  read_count integer NOT NULL DEFAULT 1 CHECK (read_count >= 1),
  antenna smallint,
  first_seen_at timestamptz NOT NULL,
  last_seen_at timestamptz NOT NULL,
  device_id uuid NOT NULL REFERENCES app.devices(id) ON DELETE RESTRICT,
  PRIMARY KEY (id, first_seen_at),
  UNIQUE (session_id, epc, first_seen_at)
) PARTITION BY RANGE (first_seen_at);

CREATE INDEX idx_scan_reads_company_epc ON app.scan_reads (company_id, epc);
CREATE INDEX idx_scan_reads_session_class ON app.scan_reads (session_id, classification);

CREATE TRIGGER trg_scan_reads_append_only
  BEFORE UPDATE OR DELETE ON app.scan_reads
  FOR EACH ROW EXECUTE FUNCTION app.deny_update_delete();

-- 8.5 audit_results (std)
CREATE TABLE app.audit_results (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES app.companies(id) ON DELETE RESTRICT,
  session_id uuid NOT NULL REFERENCES app.scan_sessions(id) ON DELETE RESTRICT,
  asset_id uuid REFERENCES app.assets(id) ON DELETE RESTRICT,
  epc text,
  result app.audit_result NOT NULL,
  home_location_id uuid REFERENCES app.locations(id) ON DELETE RESTRICT,
  action_taken app.audit_action NOT NULL DEFAULT 'none',
  action_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  action_at timestamptz,
  book_value numeric(18,2),
  approved boolean,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  updated_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  version integer NOT NULL DEFAULT 1
);

CREATE UNIQUE INDEX uq_audit_results_session_asset
  ON app.audit_results (session_id, asset_id)
  WHERE asset_id IS NOT NULL;

CREATE UNIQUE INDEX uq_audit_results_session_epc
  ON app.audit_results (session_id, epc)
  WHERE asset_id IS NULL;

CREATE INDEX idx_audit_results_session_result ON app.audit_results (company_id, session_id, result);

CREATE TRIGGER trg_audit_results_updated_at
  BEFORE UPDATE ON app.audit_results
  FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();

-- 8.6 unknown_tags (std)
CREATE TABLE app.unknown_tags (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES app.companies(id) ON DELETE RESTRICT,
  epc text NOT NULL,
  tid text,
  first_seen_at timestamptz NOT NULL,
  last_seen_at timestamptz NOT NULL,
  last_location_id uuid REFERENCES app.locations(id) ON DELETE RESTRICT,
  seen_count integer NOT NULL DEFAULT 1 CHECK (seen_count >= 1),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'bound', 'ignored', 'foreign')),
  bound_asset_id uuid REFERENCES app.assets(id) ON DELETE RESTRICT,
  reported_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  note text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  updated_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  version integer NOT NULL DEFAULT 1,
  UNIQUE (company_id, epc)
);

CREATE TRIGGER trg_unknown_tags_updated_at
  BEFORE UPDATE ON app.unknown_tags
  FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();

-- 9.1 missing_cases (std; disposal_id FK added in migration 0014)
CREATE TABLE app.missing_cases (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES app.companies(id) ON DELETE RESTRICT,
  asset_id uuid NOT NULL REFERENCES app.assets(id) ON DELETE RESTRICT,
  opened_by_session_id uuid REFERENCES app.scan_sessions(id) ON DELETE RESTRICT,
  last_seen_at timestamptz,
  last_seen_location_id uuid REFERENCES app.locations(id) ON DELETE RESTRICT,
  missing_since timestamptz NOT NULL,
  reason_code text,
  book_value numeric(18,2),
  status app.missing_status NOT NULL DEFAULT 'missing',
  recovered_at timestamptz,
  recovered_location_id uuid REFERENCES app.locations(id) ON DELETE RESTRICT,
  recovered_method app.recovery_method,
  recovered_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  recovered_device_id uuid REFERENCES app.devices(id) ON DELETE RESTRICT,
  disposal_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  updated_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  version integer NOT NULL DEFAULT 1
);

CREATE UNIQUE INDEX uq_missing_cases_open_asset
  ON app.missing_cases (company_id, asset_id)
  WHERE status IN ('missing', 'watching', 'write_off_requested');

CREATE INDEX idx_missing_cases_company_status_since ON app.missing_cases (company_id, status, missing_since);

CREATE TRIGGER trg_missing_cases_updated_at
  BEFORE UPDATE ON app.missing_cases
  FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();

-- 9.2 watchlists (std, soft)
CREATE TABLE app.watchlists (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES app.companies(id) ON DELETE RESTRICT,
  name text NOT NULL,
  mode text NOT NULL CHECK (mode IN ('assets', 'filter')),
  asset_ids uuid[] NOT NULL DEFAULT '{}',
  filter jsonb,
  push_branch_ids uuid[] NOT NULL DEFAULT '{}',
  stop_after date,
  alert_user_ids uuid[] NOT NULL DEFAULT '{}',
  alert_channels app.notification_channel[] NOT NULL DEFAULT '{in_app}',
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  updated_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  version integer NOT NULL DEFAULT 1
);

CREATE TRIGGER trg_watchlists_updated_at
  BEFORE UPDATE ON app.watchlists
  FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();

-- 9.3 watchlist_hits (append-only)
CREATE TABLE app.watchlist_hits (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES app.companies(id) ON DELETE RESTRICT,
  watchlist_id uuid NOT NULL REFERENCES app.watchlists(id) ON DELETE RESTRICT,
  asset_id uuid NOT NULL REFERENCES app.assets(id) ON DELETE RESTRICT,
  seen_location_id uuid REFERENCES app.locations(id) ON DELETE RESTRICT,
  device_id uuid NOT NULL REFERENCES app.devices(id) ON DELETE RESTRICT,
  user_id uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  rssi smallint,
  seen_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX idx_watchlist_hits_company_seen ON app.watchlist_hits (company_id, seen_at DESC);

CREATE TRIGGER trg_watchlist_hits_append_only
  BEFORE UPDATE OR DELETE ON app.watchlist_hits
  FOR EACH ROW EXECUTE FUNCTION app.deny_update_delete();
