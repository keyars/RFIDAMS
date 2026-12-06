-- ============================================================================
-- Migration 0049: the asset register lists a branch's newest assets without sorting the whole table
-- ============================================================================
CREATE INDEX idx_assets_company_branch_updated ON app.assets (company_id, branch_id, updated_at, id);
CREATE INDEX idx_assets_company_branch_name ON app.assets (company_id, branch_id, name, id);
CREATE INDEX idx_assets_company_branch_code ON app.assets (company_id, branch_id, asset_code);
ANALYZE app.assets;
