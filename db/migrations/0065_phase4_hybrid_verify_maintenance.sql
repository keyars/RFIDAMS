-- Phase 4: Usage-Triggered Preventive Maintenance, Employee 1-Click Self-Verification Links,
-- and Tagless Checklist Verifications.
-- 100% additive migration with full Row Level Security.

-- 1. Usage-triggered preventive maintenance columns on app.assets
ALTER TABLE app.assets
  ADD COLUMN IF NOT EXISTS service_every_n_uses integer CHECK (service_every_n_uses IS NULL OR service_every_n_uses > 0),
  ADD COLUMN IF NOT EXISTS last_serviced_usage_count integer NOT NULL DEFAULT 0 CHECK (last_serviced_usage_count >= 0);

-- 2. Employee 1-Click Self-Verification Requests
CREATE TABLE IF NOT EXISTS app.self_verification_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES app.companies(id) ON DELETE RESTRICT,
  branch_id uuid NOT NULL REFERENCES app.branches(id) ON DELETE RESTRICT,
  asset_id uuid NOT NULL REFERENCES app.assets(id) ON DELETE RESTRICT,
  checkout_id uuid REFERENCES app.checkouts(id) ON DELETE SET NULL,
  employee_id uuid REFERENCES app.employees(id) ON DELETE SET NULL,
  token text NOT NULL UNIQUE,
  requested_by uuid NOT NULL REFERENCES app.users(id) ON DELETE RESTRICT,
  recipient_name text NOT NULL CHECK (char_length(recipient_name) <= 160),
  recipient_email text CHECK (recipient_email IS NULL OR char_length(recipient_email) <= 200),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'confirmed', 'reported_issue', 'expired')),
  condition_reported text CHECK (condition_reported IS NULL OR char_length(condition_reported) <= 40),
  note text CHECK (note IS NULL OR char_length(note) <= 500),
  expires_at timestamptz NOT NULL,
  responded_at timestamptz,
  responded_ip text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_self_verify_company_asset
  ON app.self_verification_requests (company_id, asset_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_self_verify_token
  ON app.self_verification_requests (token);

ALTER TABLE app.self_verification_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.self_verification_requests FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS self_verification_requests_tenant ON app.self_verification_requests;
CREATE POLICY self_verification_requests_tenant ON app.self_verification_requests
  USING (company_id = app.current_company_id())
  WITH CHECK (company_id = app.current_company_id());

GRANT SELECT, INSERT, UPDATE, DELETE ON app.self_verification_requests TO app_api, app_worker;
GRANT SELECT ON app.self_verification_requests TO app_readonly;

-- Narrow SECURITY DEFINER lookup for unauthenticated 1-click self-verification links (mirrors app.public_find_company)
CREATE OR REPLACE FUNCTION app.public_find_self_verify(p_token text)
RETURNS TABLE (
  id uuid,
  company_id uuid,
  branch_id uuid,
  asset_id uuid,
  status text,
  expires_at timestamptz
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = app, pg_temp
AS $$
  SELECT r.id, r.company_id, r.branch_id, r.asset_id, r.status, r.expires_at
    FROM app.self_verification_requests r
   WHERE r.token = p_token
   LIMIT 1;
$$;

GRANT EXECUTE ON FUNCTION app.public_find_self_verify(text) TO app_api, app_worker;

-- 3. Tagless Checklist Verifications (tap-to-verify room/branch checks without RFID scanner)
CREATE TABLE IF NOT EXISTS app.tagless_verifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES app.companies(id) ON DELETE RESTRICT,
  branch_id uuid NOT NULL REFERENCES app.branches(id) ON DELETE RESTRICT,
  location_id uuid REFERENCES app.locations(id) ON DELETE SET NULL,
  asset_id uuid NOT NULL REFERENCES app.assets(id) ON DELETE RESTRICT,
  verified_by uuid REFERENCES app.users(id) ON DELETE SET NULL,
  source text NOT NULL DEFAULT 'checklist' CHECK (source IN ('checklist', 'self_verify', 'qr_scan')),
  outcome text NOT NULL CHECK (outcome IN ('present', 'in_use', 'missing', 'damaged')),
  condition text CHECK (condition IS NULL OR char_length(condition) <= 40),
  note text CHECK (note IS NULL OR char_length(note) <= 500),
  verified_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_tagless_verifications_asset
  ON app.tagless_verifications (company_id, asset_id, verified_at DESC);
CREATE INDEX IF NOT EXISTS idx_tagless_verifications_branch
  ON app.tagless_verifications (company_id, branch_id, verified_at DESC);

ALTER TABLE app.tagless_verifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.tagless_verifications FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tagless_verifications_tenant ON app.tagless_verifications;
CREATE POLICY tagless_verifications_tenant ON app.tagless_verifications
  USING (company_id = app.current_company_id())
  WITH CHECK (company_id = app.current_company_id());

GRANT SELECT, INSERT, UPDATE, DELETE ON app.tagless_verifications TO app_api, app_worker;
GRANT SELECT ON app.tagless_verifications TO app_readonly;
