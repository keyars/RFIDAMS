-- ============================================================================
-- Migration 0032: Report export files, single-use download links, schedules
-- ============================================================================

ALTER TABLE app.exports
  ADD COLUMN title text,
  -- Branches, money visibility and permissions the file was built with; checked again on download.
  -- Null for export rows written by other screens, which keep no file.
  ADD COLUMN scope_snapshot jsonb,
  ADD COLUMN error text,
  ADD COLUMN saved_report_id uuid REFERENCES app.saved_reports(id) ON DELETE SET NULL;

CREATE INDEX idx_exports_queue ON app.exports (company_id, status, created_at) WHERE scope_snapshot IS NOT NULL;
CREATE INDEX idx_exports_owner ON app.exports (company_id, requested_by, created_at DESC);

ALTER TABLE app.report_schedules ADD COLUMN last_error text;
CREATE UNIQUE INDEX uq_report_schedules_saved ON app.report_schedules (saved_report_id);
CREATE INDEX idx_report_schedules_due ON app.report_schedules (company_id, next_run_at) WHERE NOT is_paused;

CREATE TABLE app.export_downloads (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES app.companies(id) ON DELETE CASCADE,
  export_id uuid NOT NULL REFERENCES app.exports(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES app.users(id) ON DELETE RESTRICT,
  token_hash text NOT NULL UNIQUE,
  ip inet,
  expires_at timestamptz NOT NULL,
  downloaded_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_export_downloads_export ON app.export_downloads (export_id);

ALTER TABLE app.export_downloads ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.export_downloads FORCE ROW LEVEL SECURITY;
CREATE POLICY export_downloads_tenant ON app.export_downloads USING (company_id = app.current_company_id()) WITH CHECK (company_id = app.current_company_id());
GRANT SELECT, INSERT, UPDATE, DELETE ON app.export_downloads TO app_api, app_worker;
GRANT SELECT ON app.export_downloads TO app_readonly;
