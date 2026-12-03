-- ============================================================================
-- Migration 0007: Devices, enrolment, telemetry, APK releases, and offline sync
-- Reference: docs/DATABASE.md §12.1–12.6, §13.1–13.5, §23 (step 7)
-- ============================================================================

-- 12.1 device_profiles (std, soft)
CREATE TABLE app.device_profiles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES app.companies(id) ON DELETE RESTRICT,
  name text NOT NULL,
  rfid_power_dbm smallint NOT NULL DEFAULT 20 CHECK (rfid_power_dbm BETWEEN 5 AND 30),
  gen2_session text NOT NULL DEFAULT 'S1' CHECK (gen2_session IN ('S0', 'S1', 'S2', 'S3')),
  default_read_mode text NOT NULL DEFAULT 'continuous' CHECK (default_read_mode IN ('continuous', 'single')),
  auto_lock_minutes smallint NOT NULL DEFAULT 5 CHECK (auto_lock_minutes >= 1),
  offline_limit_hours integer NOT NULL DEFAULT 72 CHECK (offline_limit_hours >= 1),
  allowed_branch_ids uuid[] NOT NULL DEFAULT '{}',
  beep_enabled boolean NOT NULL DEFAULT true,
  high_contrast boolean NOT NULL DEFAULT false,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  updated_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  version integer NOT NULL DEFAULT 1,
  UNIQUE (company_id, name)
);

CREATE TRIGGER trg_device_profiles_updated_at
  BEFORE UPDATE ON app.device_profiles
  FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();

-- 12.2 devices (std)
CREATE TABLE app.devices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES app.companies(id) ON DELETE RESTRICT,
  name text NOT NULL,
  serial_number text NOT NULL,
  model text NOT NULL,
  branch_id uuid NOT NULL REFERENCES app.branches(id) ON DELETE RESTRICT,
  profile_id uuid REFERENCES app.device_profiles(id) ON DELETE RESTRICT,
  settings_override jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(settings_override) = 'object'),
  public_key text NOT NULL,
  key_attestation jsonb,
  status app.device_status NOT NULL DEFAULT 'pending_approval',
  approved_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  approved_at timestamptz,
  app_version text,
  app_version_code integer,
  os_version text,
  reader_firmware text,
  battery_pct smallint CHECK (battery_pct IS NULL OR battery_pct BETWEEN 0 AND 100),
  is_charging boolean,
  current_user_id uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  last_seen_at timestamptz,
  last_sync_at timestamptz,
  pending_upload_count integer NOT NULL DEFAULT 0 CHECK (pending_upload_count >= 0),
  disabled_reason text,
  wipe_requested_at timestamptz,
  wiped_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  updated_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  version integer NOT NULL DEFAULT 1,
  UNIQUE (company_id, name),
  UNIQUE (company_id, serial_number)
);

CREATE INDEX idx_devices_company_branch_status ON app.devices (company_id, branch_id, status);

CREATE TRIGGER trg_devices_updated_at
  BEFORE UPDATE ON app.devices
  FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();

-- 12.3 device_enrolment_codes (std)
CREATE TABLE app.device_enrolment_codes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES app.companies(id) ON DELETE RESTRICT,
  code_hash text NOT NULL,
  branch_id uuid NOT NULL REFERENCES app.branches(id) ON DELETE RESTRICT,
  device_name text NOT NULL,
  profile_id uuid REFERENCES app.device_profiles(id) ON DELETE RESTRICT,
  expires_at timestamptz NOT NULL,
  status app.enrol_code_status NOT NULL DEFAULT 'active',
  used_at timestamptz,
  used_by_device_id uuid REFERENCES app.devices(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  updated_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  version integer NOT NULL DEFAULT 1,
  UNIQUE (company_id, code_hash)
);

CREATE TRIGGER trg_device_enrolment_codes_updated_at
  BEFORE UPDATE ON app.device_enrolment_codes
  FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();

-- 12.4 device_telemetry (append-only, partitioned by month on recorded_at)
CREATE TABLE app.device_telemetry (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES app.companies(id) ON DELETE RESTRICT,
  device_id uuid NOT NULL REFERENCES app.devices(id) ON DELETE RESTRICT,
  recorded_at timestamptz NOT NULL,
  battery_pct smallint CHECK (battery_pct IS NULL OR battery_pct BETWEEN 0 AND 100),
  reader_connected boolean,
  reader_temp_c smallint,
  network text CHECK (network IS NULL OR network IN ('wifi', 'mobile', 'offline')),
  pending_upload_count integer CHECK (pending_upload_count IS NULL OR pending_upload_count >= 0),
  app_version text,
  PRIMARY KEY (id, recorded_at)
) PARTITION BY RANGE (recorded_at);

CREATE INDEX idx_device_telemetry_device_time ON app.device_telemetry (company_id, device_id, recorded_at DESC);

CREATE TRIGGER trg_device_telemetry_append_only
  BEFORE UPDATE OR DELETE ON app.device_telemetry
  FOR EACH ROW EXECUTE FUNCTION app.deny_update_delete();

-- 12.5 apk_releases (std)
CREATE TABLE app.apk_releases (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES app.companies(id) ON DELETE RESTRICT,
  version_name text NOT NULL,
  version_code integer NOT NULL CHECK (version_code >= 1),
  file_id uuid NOT NULL REFERENCES app.files(id) ON DELETE RESTRICT,
  sha256 char(64) NOT NULL,
  signing_cert_sha256 char(64) NOT NULL,
  whats_new text,
  is_mandatory boolean NOT NULL DEFAULT false,
  min_allowed boolean NOT NULL DEFAULT false,
  install_timing text NOT NULL DEFAULT 'when_idle' CHECK (install_timing IN ('now', 'when_idle', 'next_sign_in')),
  status app.release_status NOT NULL DEFAULT 'draft',
  released_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  updated_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  version integer NOT NULL DEFAULT 1,
  UNIQUE (company_id, version_code)
);

CREATE TRIGGER trg_apk_releases_updated_at
  BEFORE UPDATE ON app.apk_releases
  FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();

-- 12.6 apk_rollouts (std)
CREATE TABLE app.apk_rollouts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES app.companies(id) ON DELETE RESTRICT,
  release_id uuid NOT NULL REFERENCES app.apk_releases(id) ON DELETE RESTRICT,
  target text NOT NULL CHECK (target IN ('group', 'branch', 'device', 'all')),
  target_ids uuid[] NOT NULL DEFAULT '{}',
  percent smallint NOT NULL DEFAULT 100 CHECK (percent BETWEEN 0 AND 100),
  paused boolean NOT NULL DEFAULT false,
  installed_count integer NOT NULL DEFAULT 0 CHECK (installed_count >= 0),
  failed_count integer NOT NULL DEFAULT 0 CHECK (failed_count >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  updated_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  version integer NOT NULL DEFAULT 1
);

CREATE TRIGGER trg_apk_rollouts_updated_at
  BEFORE UPDATE ON app.apk_rollouts
  FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();

-- 13.1 offline_packages (std)
CREATE TABLE app.offline_packages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES app.companies(id) ON DELETE RESTRICT,
  device_id uuid NOT NULL REFERENCES app.devices(id) ON DELETE RESTRICT,
  location_id uuid NOT NULL REFERENCES app.locations(id) ON DELETE RESTRICT,
  reason text NOT NULL CHECK (reason IN ('task', 'manual')),
  asset_count integer NOT NULL DEFAULT 0 CHECK (asset_count >= 0),
  downloaded_at timestamptz,
  expires_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  updated_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  version integer NOT NULL DEFAULT 1,
  UNIQUE (device_id, location_id)
);

CREATE TRIGGER trg_offline_packages_updated_at
  BEFORE UPDATE ON app.offline_packages
  FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();

-- 13.2 sync_cursors (std)
CREATE TABLE app.sync_cursors (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES app.companies(id) ON DELETE RESTRICT,
  device_id uuid NOT NULL REFERENCES app.devices(id) ON DELETE RESTRICT,
  stream text NOT NULL CHECK (stream IN ('assets', 'locations', 'masters', 'tasks', 'watchlists', 'settings')),
  cursor_updated_at timestamptz NOT NULL,
  cursor_id uuid NOT NULL,
  last_pulled_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  updated_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  version integer NOT NULL DEFAULT 1,
  UNIQUE (device_id, stream)
);

CREATE TRIGGER trg_sync_cursors_updated_at
  BEFORE UPDATE ON app.sync_cursors
  FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();

-- 13.3 sync_batches (std)
CREATE TABLE app.sync_batches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES app.companies(id) ON DELETE RESTRICT,
  device_id uuid NOT NULL REFERENCES app.devices(id) ON DELETE RESTRICT,
  user_id uuid NOT NULL REFERENCES app.users(id) ON DELETE RESTRICT,
  client_batch_id uuid NOT NULL,
  direction app.sync_direction NOT NULL DEFAULT 'up',
  item_count integer NOT NULL CHECK (item_count >= 0),
  applied_count integer NOT NULL DEFAULT 0 CHECK (applied_count >= 0),
  rejected_count integer NOT NULL DEFAULT 0 CHECK (rejected_count >= 0),
  status app.sync_batch_status NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  client_created_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  updated_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  version integer NOT NULL DEFAULT 1,
  UNIQUE (company_id, client_batch_id)
);

CREATE INDEX idx_sync_batches_device_time ON app.sync_batches (company_id, device_id, received_at DESC);

CREATE TRIGGER trg_sync_batches_updated_at
  BEFORE UPDATE ON app.sync_batches
  FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();

-- 13.4 sync_conflicts (std)
CREATE TABLE app.sync_conflicts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES app.companies(id) ON DELETE RESTRICT,
  batch_id uuid NOT NULL REFERENCES app.sync_batches(id) ON DELETE RESTRICT,
  entity_type text NOT NULL,
  entity_id uuid NOT NULL,
  client_version integer,
  server_version integer,
  client_payload jsonb NOT NULL,
  resolution app.conflict_resolution NOT NULL,
  resolved_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  updated_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  version integer NOT NULL DEFAULT 1
);

CREATE TRIGGER trg_sync_conflicts_updated_at
  BEFORE UPDATE ON app.sync_conflicts
  FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();

-- 13.5 idempotency_keys (std, retained 7 days)
CREATE TABLE app.idempotency_keys (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES app.companies(id) ON DELETE RESTRICT,
  key text NOT NULL,
  user_id uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  device_id uuid REFERENCES app.devices(id) ON DELETE RESTRICT,
  route text NOT NULL,
  request_hash char(64) NOT NULL,
  response_status smallint NOT NULL,
  response_body jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  updated_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  version integer NOT NULL DEFAULT 1,
  UNIQUE (company_id, key, route)
);

CREATE INDEX idx_idempotency_keys_created_at ON app.idempotency_keys (created_at);

CREATE TRIGGER trg_idempotency_keys_updated_at
  BEFORE UPDATE ON app.idempotency_keys
  FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
