-- ============================================================================
-- Migration 0035: Devices live (signed handheld requests, enrolment, wipe, app releases)
-- ============================================================================

ALTER TABLE app.device_profiles
  ADD COLUMN default_scan_mode text NOT NULL DEFAULT 'rfid' CHECK (default_scan_mode IN ('rfid', 'barcode'));

ALTER TABLE app.devices
  ADD COLUMN is_pilot boolean NOT NULL DEFAULT false,
  ADD COLUMN storage_used_bytes bigint CHECK (storage_used_bytes IS NULL OR storage_used_bytes >= 0),
  ADD COLUMN storage_total_bytes bigint CHECK (storage_total_bytes IS NULL OR storage_total_bytes >= 0),
  ADD COLUMN settings_version integer NOT NULL DEFAULT 1,
  ADD COLUMN settings_applied_version integer,
  ADD COLUMN offline_notified_at timestamptz,
  ADD COLUMN wipe_approved_at timestamptz,
  ADD COLUMN telemetry_at timestamptz;

-- A signed request is accepted once. Rows older than the time window are removed by a job.
CREATE TABLE app.device_request_nonces (
  company_id uuid NOT NULL REFERENCES app.companies(id) ON DELETE RESTRICT,
  device_id uuid NOT NULL REFERENCES app.devices(id) ON DELETE CASCADE,
  nonce text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (device_id, nonce)
);
CREATE INDEX idx_device_request_nonces_age ON app.device_request_nonces (created_at);

CREATE TABLE app.apk_install_results (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES app.companies(id) ON DELETE RESTRICT,
  release_id uuid NOT NULL REFERENCES app.apk_releases(id) ON DELETE CASCADE,
  device_id uuid NOT NULL REFERENCES app.devices(id) ON DELETE CASCADE,
  ok boolean NOT NULL,
  reason text,
  reported_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (release_id, device_id)
);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['device_request_nonces', 'apk_install_results'] LOOP
    EXECUTE format('ALTER TABLE app.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE app.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY %I ON app.%I USING (company_id = app.current_company_id()) WITH CHECK (company_id = app.current_company_id())', t || '_tenant', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON app.%I TO app_api, app_worker', t);
    EXECUTE format('GRANT SELECT ON app.%I TO app_readonly', t);
  END LOOP;
END
$$;

CREATE INDEX idx_sessions_device_active ON app.sessions (company_id, device_id) WHERE revoked_at IS NULL AND device_id IS NOT NULL;
CREATE INDEX idx_login_attempts_device_time ON app.login_attempts (device_id, attempted_at DESC) WHERE device_id IS NOT NULL;

-- Lookups made before a company is known. Each returns only what is needed to verify the request.
CREATE FUNCTION app.auth_find_device(p_device_id uuid)
RETURNS TABLE (id uuid, company_id uuid, public_key text, status app.device_status)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = app, pg_catalog
AS $$ SELECT d.id, d.company_id, d.public_key, d.status FROM app.devices d WHERE d.id = p_device_id $$;

CREATE FUNCTION app.auth_find_enrol_code(p_code_hash text)
RETURNS TABLE (id uuid, company_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = app, pg_catalog
AS $$
  SELECT c.id, c.company_id FROM app.device_enrolment_codes c
   WHERE c.code_hash = p_code_hash AND c.status = 'active' AND c.expires_at > now()
   LIMIT 1
$$;

REVOKE ALL ON FUNCTION app.auth_find_device(uuid), app.auth_find_enrol_code(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.auth_find_device(uuid), app.auth_find_enrol_code(text) TO app_api;

-- Company-wide device rules. The minimum version is a setting, not a flag on one release.
UPDATE app.companies
   SET settings = jsonb_set(settings, '{devices}', COALESCE(settings->'devices', '{}'::jsonb)
       || jsonb_build_object('min_version_name', '2.3.0', 'min_version_code', 20300), true);
UPDATE app.apk_releases SET min_allowed = false WHERE min_allowed;
