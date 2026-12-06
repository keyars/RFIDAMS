-- Global search: recent searches and opened items (private to each person) and the indexes
-- that keep "contains" and exact lookups fast as assets grow.

CREATE TABLE app.search_recent (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES app.companies(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES app.users(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('search', 'item')),
  query text,
  entity_type text,
  entity_id text,
  label text,
  url text,
  uses integer NOT NULL DEFAULT 1,
  used_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((kind = 'search' AND query IS NOT NULL) OR (kind = 'item' AND entity_type IS NOT NULL AND entity_id IS NOT NULL AND url IS NOT NULL))
);
CREATE UNIQUE INDEX uq_search_recent_search ON app.search_recent (company_id, user_id, lower(query)) WHERE kind = 'search';
CREATE UNIQUE INDEX uq_search_recent_item ON app.search_recent (company_id, user_id, entity_type, entity_id) WHERE kind = 'item';
CREATE INDEX idx_search_recent_user ON app.search_recent (user_id, kind, used_at DESC);

ALTER TABLE app.search_recent ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.search_recent FORCE ROW LEVEL SECURITY;
-- Only the person themselves: not even a company administrator can read someone else's history
CREATE POLICY search_recent_own ON app.search_recent
  USING (company_id = app.current_company_id() AND user_id = nullif(current_setting('app.user_id', true), '')::uuid)
  WITH CHECK (company_id = app.current_company_id() AND user_id = nullif(current_setting('app.user_id', true), '')::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON app.search_recent TO app_api, app_worker;

-- Contains-search on barcode and RFID number, prefix search on the asset code
CREATE INDEX idx_assets_barcode_trgm ON app.assets USING gin (barcode_value gin_trgm_ops);
CREATE INDEX idx_assets_epc_trgm ON app.assets USING gin (current_epc gin_trgm_ops) WHERE current_epc IS NOT NULL;
CREATE INDEX idx_assets_code_prefix ON app.assets (company_id, upper(asset_code) text_pattern_ops);
-- (asset_tags already has an index on company and EPC for "was on this asset")
CREATE INDEX idx_employees_name_trgm ON app.employees USING gin (full_name gin_trgm_ops);
CREATE INDEX idx_users_name_trgm ON app.users USING gin (full_name gin_trgm_ops);
CREATE INDEX idx_users_email_trgm ON app.users USING gin ((email::text) gin_trgm_ops);
CREATE INDEX idx_devices_name_trgm ON app.devices USING gin (name gin_trgm_ops);
CREATE INDEX idx_devices_serial_trgm ON app.devices USING gin (serial_number gin_trgm_ops);
CREATE INDEX idx_locations_code_trgm ON app.locations USING gin (code gin_trgm_ops);
ANALYZE app.assets;
