-- ============================================================================
-- Migration 0010: Sign-in tables (sessions, refresh_tokens, invites, MFA, resets, login_attempts, user_scopes)
-- Reference: docs/DATABASE.md §11.2, §11.3, §11.7–11.11, §23 (step 10)
-- ============================================================================

-- 11.2 mfa_recovery_codes (std)
CREATE TABLE app.mfa_recovery_codes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES app.companies(id) ON DELETE RESTRICT,
  user_id uuid NOT NULL REFERENCES app.users(id) ON DELETE RESTRICT,
  code_hash text NOT NULL,
  used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  updated_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  version integer NOT NULL DEFAULT 1
);

CREATE INDEX idx_mfa_recovery_codes_user ON app.mfa_recovery_codes (company_id, user_id) WHERE used_at IS NULL;

CREATE TRIGGER trg_mfa_recovery_codes_updated_at
  BEFORE UPDATE ON app.mfa_recovery_codes
  FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();

-- 11.3 password_resets (std)
CREATE TABLE app.password_resets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES app.companies(id) ON DELETE RESTRICT,
  user_id uuid NOT NULL REFERENCES app.users(id) ON DELETE RESTRICT,
  token_hash text NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  requested_ip inet,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  updated_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  version integer NOT NULL DEFAULT 1
);

CREATE TRIGGER trg_password_resets_updated_at
  BEFORE UPDATE ON app.password_resets
  FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();

-- 11.7 user_scopes (std)
CREATE TABLE app.user_scopes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES app.companies(id) ON DELETE RESTRICT,
  user_id uuid NOT NULL REFERENCES app.users(id) ON DELETE RESTRICT,
  scope_all boolean NOT NULL DEFAULT false,
  branch_id uuid REFERENCES app.branches(id) ON DELETE RESTRICT,
  location_id uuid REFERENCES app.locations(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  updated_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  version integer NOT NULL DEFAULT 1
);

CREATE INDEX idx_user_scopes_user ON app.user_scopes (company_id, user_id);

CREATE TRIGGER trg_user_scopes_updated_at
  BEFORE UPDATE ON app.user_scopes
  FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();

-- 11.8 invites (std)
CREATE TABLE app.invites (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES app.companies(id) ON DELETE RESTRICT,
  email citext NOT NULL,
  full_name text,
  role_id uuid NOT NULL REFERENCES app.roles(id) ON DELETE RESTRICT,
  branch_ids uuid[] NOT NULL DEFAULT '{}',
  signs_in_on app.sign_in_client NOT NULL DEFAULT 'web',
  token_hash text NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL,
  status app.invite_status NOT NULL DEFAULT 'pending',
  invited_by uuid NOT NULL REFERENCES app.users(id) ON DELETE RESTRICT,
  accepted_user_id uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  accepted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  updated_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  version integer NOT NULL DEFAULT 1
);

CREATE INDEX idx_invites_company_status ON app.invites (company_id, status, expires_at);

CREATE TRIGGER trg_invites_updated_at
  BEFORE UPDATE ON app.invites
  FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();

-- 11.9 sessions (std)
CREATE TABLE app.sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES app.companies(id) ON DELETE RESTRICT,
  user_id uuid NOT NULL REFERENCES app.users(id) ON DELETE RESTRICT,
  client app.session_client NOT NULL,
  device_id uuid REFERENCES app.devices(id) ON DELETE RESTRICT,
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  ip inet,
  user_agent text,
  mfa_passed_at timestamptz,
  revoked_at timestamptz,
  revoked_reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  updated_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  version integer NOT NULL DEFAULT 1
);

CREATE INDEX idx_sessions_user_active ON app.sessions (company_id, user_id) WHERE revoked_at IS NULL;

CREATE TRIGGER trg_sessions_updated_at
  BEFORE UPDATE ON app.sessions
  FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();

-- 11.10 refresh_tokens (std)
CREATE TABLE app.refresh_tokens (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES app.companies(id) ON DELETE RESTRICT,
  session_id uuid NOT NULL REFERENCES app.sessions(id) ON DELETE RESTRICT,
  token_hash text NOT NULL UNIQUE,
  family_id uuid NOT NULL,
  issued_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  updated_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  version integer NOT NULL DEFAULT 1
);

CREATE INDEX idx_refresh_tokens_family ON app.refresh_tokens (company_id, family_id);

CREATE TRIGGER trg_refresh_tokens_updated_at
  BEFORE UPDATE ON app.refresh_tokens
  FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();

-- 11.11 login_attempts (append-only; company_id nullable when identifier unknown)
CREATE TABLE app.login_attempts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid REFERENCES app.companies(id) ON DELETE RESTRICT,
  identifier_hash text NOT NULL,
  client app.session_client NOT NULL,
  device_id uuid REFERENCES app.devices(id) ON DELETE RESTRICT,
  ip inet,
  success boolean NOT NULL,
  failure_reason text,
  attempted_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX idx_login_attempts_identifier_time ON app.login_attempts (identifier_hash, attempted_at DESC);

CREATE TRIGGER trg_login_attempts_append_only
  BEFORE UPDATE OR DELETE ON app.login_attempts
  FOR EACH ROW EXECUTE FUNCTION app.deny_update_delete();
