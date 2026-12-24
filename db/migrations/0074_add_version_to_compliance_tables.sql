-- ============================================================================
-- Migration 0074: Add missing version column required by app.set_updated_at()
--   trigger on app.asset_contracts and app.asset_downtime_logs.
-- ============================================================================

ALTER TABLE app.asset_contracts
  ADD COLUMN IF NOT EXISTS version integer NOT NULL DEFAULT 1;

ALTER TABLE app.asset_downtime_logs
  ADD COLUMN IF NOT EXISTS version integer NOT NULL DEFAULT 1;
