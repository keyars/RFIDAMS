-- M5 Scan: an asset created from an unknown tag on a handheld is sent once, even if the answer is lost.
ALTER TABLE app.assets ADD COLUMN IF NOT EXISTS client_ref uuid;
CREATE UNIQUE INDEX IF NOT EXISTS uq_assets_client_ref ON app.assets (company_id, client_ref) WHERE client_ref IS NOT NULL;
