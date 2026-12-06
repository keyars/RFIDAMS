-- ============================================================================
-- Migration 0046: indexes for the slowest lists
-- ============================================================================

-- The watchlist row function looks up an asset's open case once per candidate; without this it scans every case each time
CREATE INDEX idx_missing_cases_asset_status ON app.missing_cases (asset_id, status);
