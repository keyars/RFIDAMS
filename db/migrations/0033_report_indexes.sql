-- ============================================================================
-- Migration 0033: Indexes for sorting the asset-level report lists
-- ============================================================================

-- Name, either direction
CREATE INDEX idx_assets_company_name_id ON app.assets (company_id, name, id);
-- Cost and book value keep empty values last in both directions, so each direction needs its own index
CREATE INDEX idx_assets_company_cost_asc ON app.assets (company_id, cost, id);
CREATE INDEX idx_assets_company_cost_desc ON app.assets (company_id, cost DESC NULLS LAST, id DESC);
CREATE INDEX idx_assets_company_book_asc ON app.assets (company_id, book_value, id);
CREATE INDEX idx_assets_company_book_desc ON app.assets (company_id, book_value DESC NULLS LAST, id DESC);

ANALYZE app.assets;
