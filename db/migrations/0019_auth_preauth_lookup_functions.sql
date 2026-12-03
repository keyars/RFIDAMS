-- ============================================================================
-- Migration 0019: Pre-auth lookup functions for app_api (RLS-safe)
-- Reference: docs/DATABASE.md §2, §11, §20
--
-- Why SECURITY DEFINER here:
-- During web login / cookie session verification / refresh token rotation, the
-- API does not yet know app.company_id. Rather than granting app_api BYPASSRLS,
-- these 3 minimal, read-only lookup functions return ONLY the auth fields needed
-- to verify credentials/tokens and establish SET LOCAL app.company_id for the
-- rest of the request.
-- ============================================================================

CREATE OR REPLACE FUNCTION app.auth_find_web_user(p_email citext)
RETURNS TABLE (
  id uuid,
  company_id uuid,
  company_code text,
  company_name text,
  full_name text,
  email citext,
  role_id uuid,
  role_name text,
  data_scope app.data_scope,
  signs_in_on app.sign_in_client,
  status app.user_status,
  password_hash text,
  mfa_enabled boolean,
  mfa_secret_enc bytea,
  failed_attempts smallint,
  locked_until timestamptz,
  must_change_password boolean,
  default_branch_id uuid
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = app, pg_catalog
AS $$
  SELECT
    u.id,
    u.company_id,
    c.code AS company_code,
    c.name AS company_name,
    u.full_name,
    u.email,
    u.role_id,
    r.name AS role_name,
    r.data_scope,
    u.signs_in_on,
    u.status,
    u.password_hash,
    u.mfa_enabled,
    u.mfa_secret_enc,
    u.failed_attempts,
    u.locked_until,
    u.must_change_password,
    u.default_branch_id
  FROM app.users u
  JOIN app.companies c ON c.id = u.company_id
  JOIN app.roles r ON r.id = u.role_id
  WHERE u.email = p_email
    AND c.is_active = true
  LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION app.auth_find_session(p_session_id uuid)
RETURNS TABLE (
  session_id uuid,
  company_id uuid,
  user_id uuid,
  client app.session_client,
  expires_at timestamptz,
  mfa_passed_at timestamptz,
  revoked_at timestamptz
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = app, pg_catalog
AS $$
  SELECT
    s.id AS session_id,
    s.company_id,
    s.user_id,
    s.client,
    s.expires_at,
    s.mfa_passed_at,
    s.revoked_at
  FROM app.sessions s
  WHERE s.id = p_session_id
  LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION app.auth_find_refresh_token(p_token_hash text)
RETURNS TABLE (
  token_id uuid,
  company_id uuid,
  session_id uuid,
  user_id uuid,
  family_id uuid,
  expires_at timestamptz,
  used_at timestamptz,
  revoked_at timestamptz
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = app, pg_catalog
AS $$
  SELECT
    rt.id AS token_id,
    rt.company_id,
    rt.session_id,
    s.user_id,
    rt.family_id,
    rt.expires_at,
    rt.used_at,
    rt.revoked_at
  FROM app.refresh_tokens rt
  JOIN app.sessions s ON s.id = rt.session_id
  WHERE rt.token_hash = p_token_hash
  LIMIT 1;
$$;

REVOKE ALL ON FUNCTION
  app.auth_find_web_user(citext),
  app.auth_find_session(uuid),
  app.auth_find_refresh_token(text)
FROM PUBLIC;

GRANT EXECUTE ON FUNCTION
  app.auth_find_web_user(citext),
  app.auth_find_session(uuid),
  app.auth_find_refresh_token(text)
TO app_api;
