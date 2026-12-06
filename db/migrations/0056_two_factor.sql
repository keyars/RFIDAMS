-- Two-step sign-in: once-only codes, a lock after wrong codes, and a "fresh code" mark for risky actions.
-- The secret and the recovery codes keep their existing homes (users.mfa_secret_enc, mfa_recovery_codes).

ALTER TABLE app.users
  ADD COLUMN mfa_last_step bigint,                              -- number of the last accepted 30-second step: a code is good once
  ADD COLUMN mfa_failed_attempts integer NOT NULL DEFAULT 0,    -- wrong codes since the last good one
  ADD COLUMN mfa_locked_until timestamptz,                      -- two-step sign-in is refused until then
  ADD COLUMN mfa_last_used_at timestamptz,
  ADD COLUMN mfa_key_id smallint NOT NULL DEFAULT 1;            -- which encryption key sealed the secret (for key rotation later)

ALTER TABLE app.sessions
  ADD COLUMN mfa_fresh_until timestamptz;                       -- a code was typed recently: risky actions are allowed until then

-- A person's own sessions are listed on "My security"
CREATE INDEX IF NOT EXISTS idx_sessions_user_recent ON app.sessions (company_id, user_id, last_seen_at DESC) WHERE client = 'web';
