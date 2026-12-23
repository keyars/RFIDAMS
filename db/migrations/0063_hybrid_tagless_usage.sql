-- Hybrid / Non-RFID (Tagless & QR/Barcode) Asset Tracking + Usage Frequency & Custody Ledger
-- 100% additive migration: all existing assets default to tracking_mode = 'rfid'.

ALTER TABLE app.assets
  ADD COLUMN IF NOT EXISTS tracking_mode text NOT NULL DEFAULT 'rfid'
    CHECK (tracking_mode IN ('rfid', 'qr_barcode', 'tagless')),
  ADD COLUMN IF NOT EXISTS usage_count integer NOT NULL DEFAULT 0 CHECK (usage_count >= 0),
  ADD COLUMN IF NOT EXISTS total_usage_minutes integer NOT NULL DEFAULT 0 CHECK (total_usage_minutes >= 0),
  ADD COLUMN IF NOT EXISTS last_used_at timestamptz;

CREATE INDEX IF NOT EXISTS idx_assets_company_tracking_mode
  ON app.assets (company_id, tracking_mode) WHERE is_active = true;

-- Enrich check-outs for Web / Non-Scanner Mobile direct issuance (no handheld device required)
ALTER TABLE app.checkouts
  ADD COLUMN IF NOT EXISTS checkout_condition text,
  ADD COLUMN IF NOT EXISTS purpose_note text,
  ADD COLUMN IF NOT EXISTS checkout_channel text NOT NULL DEFAULT 'handheld'
    CHECK (checkout_channel IN ('handheld', 'web', 'mobile_non_scanner'));

-- Dedicated Usage Log table for Quick "Log Use" sessions (shared tools, vehicles, projectors, lab gear)
CREATE TABLE IF NOT EXISTS app.asset_usage_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES app.companies(id) ON DELETE RESTRICT,
  asset_id uuid NOT NULL REFERENCES app.assets(id) ON DELETE RESTRICT,
  employee_id uuid REFERENCES app.employees(id) ON DELETE RESTRICT,
  logged_by uuid NOT NULL REFERENCES app.users(id) ON DELETE RESTRICT,
  started_at timestamptz NOT NULL DEFAULT now(),
  ended_at timestamptz,
  duration_minutes integer NOT NULL DEFAULT 0 CHECK (duration_minutes >= 0),
  meter_reading numeric(12, 2),
  meter_unit text CHECK (meter_unit IS NULL OR char_length(meter_unit) <= 24),
  purpose text CHECK (purpose IS NULL OR char_length(purpose) <= 240),
  condition_after text CHECK (condition_after IS NULL OR char_length(condition_after) <= 40),
  notes text CHECK (notes IS NULL OR char_length(notes) <= 500),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_asset_usage_logs_asset
  ON app.asset_usage_logs (company_id, asset_id, started_at DESC);
CREATE INDEX IF NOT EXISTS idx_asset_usage_logs_employee
  ON app.asset_usage_logs (company_id, employee_id, started_at DESC) WHERE employee_id IS NOT NULL;

ALTER TABLE app.asset_usage_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.asset_usage_logs FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS asset_usage_logs_tenant ON app.asset_usage_logs;
CREATE POLICY asset_usage_logs_tenant ON app.asset_usage_logs
  USING (company_id = app.current_company_id())
  WITH CHECK (company_id = app.current_company_id());

GRANT SELECT, INSERT, UPDATE, DELETE ON app.asset_usage_logs TO app_api, app_worker;
GRANT SELECT ON app.asset_usage_logs TO app_readonly;

-- Backfill usage counters from historical check-outs so existing assets immediately show real usage stats
UPDATE app.assets a
   SET usage_count = s.cnt,
       total_usage_minutes = s.mins,
       last_used_at = s.last_at
  FROM (
    SELECT c.asset_id,
           count(*)::int AS cnt,
           COALESCE(sum(GREATEST(0, EXTRACT(EPOCH FROM (COALESCE(c.checked_in_at, now()) - c.checked_out_at)) / 60.0))::int, 0) AS mins,
           max(c.checked_out_at) AS last_at
      FROM app.checkouts c
     GROUP BY c.asset_id
  ) s
 WHERE a.id = s.asset_id AND a.usage_count = 0;
