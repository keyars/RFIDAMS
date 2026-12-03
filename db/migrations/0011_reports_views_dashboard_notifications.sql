-- ============================================================================
-- Migration 0011: Reports, exports, saved views, dashboard layouts, notifications
-- Reference: docs/DATABASE.md §14.1–14.6, §15.1–15.2, §23 (step 11)
-- ============================================================================

-- 14.1 report_definitions (global, no company_id)
CREATE TABLE app.report_definitions (
  key text PRIMARY KEY,
  group_key text NOT NULL CHECK (group_key IN ('assets', 'tags', 'audits', 'missing', 'operations', 'devices', 'users', 'finance')),
  title text NOT NULL,
  required_permission text NOT NULL REFERENCES app.permissions(key) ON DELETE RESTRICT,
  default_filters jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(default_filters) = 'object'),
  supports_chart boolean NOT NULL DEFAULT true
);

-- 14.2 saved_reports (std)
CREATE TABLE app.saved_reports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES app.companies(id) ON DELETE RESTRICT,
  report_key text NOT NULL REFERENCES app.report_definitions(key) ON DELETE RESTRICT,
  name text NOT NULL,
  filters jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(filters) = 'object'),
  owner_user_id uuid NOT NULL REFERENCES app.users(id) ON DELETE RESTRICT,
  shared_with_role_ids uuid[] NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  updated_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  version integer NOT NULL DEFAULT 1
);

CREATE TRIGGER trg_saved_reports_updated_at
  BEFORE UPDATE ON app.saved_reports
  FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();

-- 14.3 report_schedules (std)
CREATE TABLE app.report_schedules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES app.companies(id) ON DELETE RESTRICT,
  saved_report_id uuid NOT NULL REFERENCES app.saved_reports(id) ON DELETE RESTRICT,
  frequency app.schedule_frequency NOT NULL,
  send_time time NOT NULL,
  day_of_week smallint CHECK (day_of_week IS NULL OR day_of_week BETWEEN 1 AND 7),
  day_of_month smallint CHECK (day_of_month IS NULL OR day_of_month BETWEEN 1 AND 31),
  format app.export_format NOT NULL DEFAULT 'xlsx',
  period text NOT NULL,
  recipient_user_ids uuid[] NOT NULL DEFAULT '{}',
  recipient_role_ids uuid[] NOT NULL DEFAULT '{}',
  is_paused boolean NOT NULL DEFAULT false,
  last_sent_at timestamptz,
  next_run_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  updated_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  version integer NOT NULL DEFAULT 1
);

CREATE INDEX idx_report_schedules_next_run ON app.report_schedules (next_run_at) WHERE is_paused = false;

CREATE TRIGGER trg_report_schedules_updated_at
  BEFORE UPDATE ON app.report_schedules
  FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();

-- 14.4 exports (std)
CREATE TABLE app.exports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES app.companies(id) ON DELETE RESTRICT,
  kind text NOT NULL CHECK (kind IN ('report', 'asset_register', 'activity_log', 'company_data')),
  report_key text REFERENCES app.report_definitions(key) ON DELETE RESTRICT,
  filters jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(filters) = 'object'),
  format app.export_format NOT NULL,
  include_chart boolean NOT NULL DEFAULT false,
  include_asset_rows boolean NOT NULL DEFAULT false,
  include_diffs boolean NOT NULL DEFAULT false,
  include_ips boolean NOT NULL DEFAULT false,
  status app.job_state NOT NULL DEFAULT 'queued',
  progress_pct smallint NOT NULL DEFAULT 0 CHECK (progress_pct BETWEEN 0 AND 100),
  row_count bigint CHECK (row_count IS NULL OR row_count >= 0),
  file_id uuid REFERENCES app.files(id) ON DELETE RESTRICT,
  job_id uuid,
  requested_by uuid NOT NULL REFERENCES app.users(id) ON DELETE RESTRICT,
  expires_at timestamptz NOT NULL DEFAULT (now() + interval '7 days'),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  updated_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  version integer NOT NULL DEFAULT 1
);

CREATE INDEX idx_exports_company_requested ON app.exports (company_id, requested_by, created_at DESC);

CREATE TRIGGER trg_exports_updated_at
  BEFORE UPDATE ON app.exports
  FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();

-- 14.5 saved_views (std)
CREATE TABLE app.saved_views (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES app.companies(id) ON DELETE RESTRICT,
  page_key text NOT NULL,
  name text NOT NULL,
  filters jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(filters) = 'object'),
  columns jsonb,
  sort jsonb,
  owner_user_id uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  is_system boolean NOT NULL DEFAULT false,
  sort_order integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  updated_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  version integer NOT NULL DEFAULT 1
);

CREATE INDEX idx_saved_views_company_page ON app.saved_views (company_id, page_key, sort_order);

CREATE TRIGGER trg_saved_views_updated_at
  BEFORE UPDATE ON app.saved_views
  FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();

-- 14.6 dashboard_layouts (std)
CREATE TABLE app.dashboard_layouts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES app.companies(id) ON DELETE RESTRICT,
  user_id uuid NOT NULL REFERENCES app.users(id) ON DELETE RESTRICT,
  client app.session_client NOT NULL,
  widgets jsonb NOT NULL CHECK (jsonb_typeof(widgets) = 'array'),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  updated_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  version integer NOT NULL DEFAULT 1,
  UNIQUE (user_id, client)
);

CREATE TRIGGER trg_dashboard_layouts_updated_at
  BEFORE UPDATE ON app.dashboard_layouts
  FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();

-- 15.1 notification_rules (std)
CREATE TABLE app.notification_rules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES app.companies(id) ON DELETE RESTRICT,
  event_key text NOT NULL,
  email boolean NOT NULL DEFAULT false,
  in_app boolean NOT NULL DEFAULT true,
  handheld boolean NOT NULL DEFAULT false,
  recipient_role_ids uuid[] NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  updated_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  version integer NOT NULL DEFAULT 1,
  UNIQUE (company_id, event_key)
);

CREATE TRIGGER trg_notification_rules_updated_at
  BEFORE UPDATE ON app.notification_rules
  FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();

-- 15.2 notifications (std)
CREATE TABLE app.notifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES app.companies(id) ON DELETE RESTRICT,
  user_id uuid NOT NULL REFERENCES app.users(id) ON DELETE RESTRICT,
  event_key text NOT NULL,
  title text NOT NULL,
  body text,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(payload) = 'object'),
  channel app.notification_channel NOT NULL,
  sent_at timestamptz,
  read_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  updated_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  version integer NOT NULL DEFAULT 1
);

CREATE INDEX idx_notifications_user_unread
  ON app.notifications (user_id, read_at NULLS FIRST, created_at DESC);

CREATE TRIGGER trg_notifications_updated_at
  BEFORE UPDATE ON app.notifications
  FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
