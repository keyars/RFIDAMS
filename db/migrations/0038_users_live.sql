-- ============================================================================
-- Migration 0038: Users & Roles live (invites, one-time links, PIN change, locks that expire)
-- ============================================================================

ALTER TABLE app.users ADD COLUMN pin_must_change boolean NOT NULL DEFAULT false;

ALTER TABLE app.invites
  ADD COLUMN login_id text,
  ADD COLUMN revoked_at timestamptz,
  ADD COLUMN revoked_by uuid REFERENCES app.users(id) ON DELETE RESTRICT,
  ADD COLUMN resent_at timestamptz,
  ADD COLUMN resend_count integer NOT NULL DEFAULT 0 CHECK (resend_count >= 0);

-- One pending invite per email
CREATE UNIQUE INDEX uq_invites_pending_email ON app.invites (company_id, email) WHERE status = 'pending';

CREATE INDEX idx_user_scopes_branch ON app.user_scopes (company_id, branch_id) WHERE branch_id IS NOT NULL;
CREATE INDEX idx_password_resets_user ON app.password_resets (company_id, user_id) WHERE used_at IS NULL;

-- Links are opened by people who are not signed in, so the company is not known yet.
CREATE FUNCTION app.auth_find_invite(p_token_hash text)
RETURNS TABLE (id uuid, company_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = app, pg_catalog
AS $$ SELECT i.id, i.company_id FROM app.invites i WHERE i.token_hash = p_token_hash $$;

CREATE FUNCTION app.auth_find_reset(p_token_hash text)
RETURNS TABLE (id uuid, company_id uuid, user_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = app, pg_catalog
AS $$ SELECT r.id, r.company_id, r.user_id FROM app.password_resets r WHERE r.token_hash = p_token_hash $$;

REVOKE ALL ON FUNCTION app.auth_find_invite(text), app.auth_find_reset(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.auth_find_invite(text), app.auth_find_reset(text) TO app_api;

-- A lock that ran out is not a lock
UPDATE app.users SET status = 'active', failed_attempts = 0, locked_until = NULL
 WHERE status = 'locked' AND locked_until IS NOT NULL AND locked_until <= now();
