-- ============================================================================
-- Migration 0044: Activity log live
--   * sensitive values never enter the chain (redaction before the hash is made)
--   * a missing branch is filled in from the record the entry is about
--   * the integrity check can start part-way, and survives old months being archived
--   * indexes for the list, filters and search
-- ============================================================================

-- ---- Redaction: exact key names, at any depth ----
CREATE FUNCTION app.activity_redact(j jsonb)
RETURNS jsonb
LANGUAGE plpgsql IMMUTABLE
AS $$
DECLARE
  k text;
  v jsonb;
  out jsonb;
BEGIN
  IF j IS NULL THEN RETURN NULL; END IF;
  IF jsonb_typeof(j) = 'object' THEN
    out := '{}'::jsonb;
    FOR k, v IN SELECT * FROM jsonb_each(j) LOOP
      IF lower(k) IN ('password', 'password_hash', 'new_password', 'current_password', 'totp', 'totp_secret', 'mfa_secret', 'recovery_codes',
                      'token', 'access_token', 'refresh_token', 'secret', 'signing_secret', 'smtp_password', 'api_key', 'key_hash',
                      'session', 'otp', 'code_hash', 'enrolment_code_value', 'private_key', 'authorization') THEN
        out := out || jsonb_build_object(k, '[hidden]');
      ELSE
        out := out || jsonb_build_object(k, app.activity_redact(v));
      END IF;
    END LOOP;
    RETURN out;
  ELSIF jsonb_typeof(j) = 'array' THEN
    RETURN COALESCE((SELECT jsonb_agg(app.activity_redact(e)) FROM jsonb_array_elements(j) e), '[]'::jsonb);
  END IF;
  RETURN j;
END
$$;

-- Runs before the chain trigger (triggers fire in name order): redact, then fill the branch
CREATE FUNCTION app.activity_prepare() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  NEW.before := app.activity_redact(NEW.before);
  NEW.after := app.activity_redact(NEW.after);
  IF NEW.branch_id IS NULL AND NEW.entity_id IS NOT NULL THEN
    IF NEW.entity_type = 'asset' THEN
      SELECT branch_id INTO NEW.branch_id FROM app.assets WHERE id = NEW.entity_id;
    ELSIF NEW.entity_type = 'location' THEN
      SELECT branch_id INTO NEW.branch_id FROM app.locations WHERE id = NEW.entity_id;
    END IF;
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER trg_activity_log_0_prepare
  BEFORE INSERT ON app.activity_log
  FOR EACH ROW EXECUTE FUNCTION app.activity_prepare();

-- ---- Checks: what kind, how long, and where a problem was ----
ALTER TABLE app.activity_log_checks
  ADD COLUMN kind text NOT NULL DEFAULT 'manual' CHECK (kind IN ('nightly', 'weekly_full', 'manual')),
  ADD COLUMN duration_ms integer,
  ADD COLUMN problem_seq bigint;

-- ---- The entry before the first live one may be in the archive ----
CREATE FUNCTION app.activity_hash_of(p_company uuid, p_seq bigint)
RETURNS char(64)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = app, pg_catalog
AS $$
DECLARE
  v_hash char(64);
  r record;
BEGIN
  IF p_company IS DISTINCT FROM app.current_company_id() THEN RETURN NULL; END IF;
  SELECT hash INTO v_hash FROM app.activity_log WHERE company_id = p_company AND seq = p_seq;
  IF v_hash IS NOT NULL THEN RETURN v_hash; END IF;
  FOR r IN SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'archive' AND c.relname LIKE 'activity\_log\_%' AND c.relkind = 'r' LOOP
    EXECUTE format('SELECT hash FROM archive.%I WHERE company_id = $1 AND seq = $2', r.relname) INTO v_hash USING p_company, p_seq;
    IF v_hash IS NOT NULL THEN RETURN v_hash; END IF;
  END LOOP;
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION app.activity_hash_of(uuid, bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.activity_hash_of(uuid, bigint) TO app_api, app_worker;

-- ---- The check: from a position (or the first live entry), no gaps, every hash right ----
DROP FUNCTION app.verify_activity_log_chain(uuid);
CREATE FUNCTION app.verify_activity_log_chain(p_company_id uuid, p_from_seq bigint DEFAULT NULL, p_kind text DEFAULT 'manual')
RETURNS app.activity_log_checks
LANGUAGE plpgsql AS $$
DECLARE
  v_rec record;
  v_started timestamptz := clock_timestamp();
  v_start bigint;
  v_expected_seq bigint;
  v_expected_prev char(64);
  v_canonical text;
  v_from bigint := 0;
  v_to bigint := 0;
  v_ok boolean := true;
  v_problem text := NULL;
  v_problem_seq bigint := NULL;
  v_result app.activity_log_checks;
BEGIN
  v_start := COALESCE(p_from_seq, (SELECT min(seq) FROM app.activity_log WHERE company_id = p_company_id), 1);
  IF v_start <= 1 THEN
    v_start := 1;
    v_expected_prev := repeat('0', 64);
  ELSE
    v_expected_prev := app.activity_hash_of(p_company_id, v_start - 1);
  END IF;
  v_expected_seq := v_start;

  FOR v_rec IN SELECT * FROM app.activity_log WHERE company_id = p_company_id AND seq >= v_start ORDER BY seq ASC LOOP
    IF v_from = 0 THEN v_from := v_rec.seq; END IF;
    v_to := v_rec.seq;
    IF v_rec.seq <> v_expected_seq THEN
      v_ok := false; v_problem := 'gap'; v_problem_seq := v_expected_seq; EXIT;
    END IF;
    IF v_expected_prev IS NULL OR v_rec.prev_hash <> v_expected_prev THEN
      v_ok := false; v_problem := CASE WHEN v_expected_prev IS NULL THEN 'gap' ELSE 'hash_mismatch' END; v_problem_seq := v_rec.seq; EXIT;
    END IF;
    v_canonical := concat_ws('|', v_rec.prev_hash, v_rec.company_id::text, v_rec.seq::text,
      to_char(v_rec.occurred_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
      COALESCE(v_rec.actor_user_id::text, ''), COALESCE(v_rec.actor_device_id::text, ''), COALESCE(v_rec.actor_api_key_id::text, ''),
      v_rec.category, v_rec.module, v_rec.action, COALESCE(v_rec.entity_type, ''), COALESCE(v_rec.entity_id::text, ''),
      v_rec.summary, COALESCE(v_rec.before::text, ''), COALESCE(v_rec.after::text, ''));
    IF encode(digest(v_canonical, 'sha256'), 'hex') <> v_rec.hash THEN
      v_ok := false; v_problem := 'hash_mismatch'; v_problem_seq := v_rec.seq; EXIT;
    END IF;
    v_expected_seq := v_rec.seq + 1;
    v_expected_prev := v_rec.hash;
  END LOOP;

  -- Entries missing at the very end (the chain state says there are more)
  IF v_ok THEN
    IF EXISTS (SELECT 1 FROM app.activity_log_chain_state s WHERE s.company_id = p_company_id AND s.last_seq > v_expected_seq - 1) THEN
      v_ok := false; v_problem := 'gap'; v_problem_seq := v_expected_seq;
    END IF;
  END IF;

  INSERT INTO app.activity_log_checks (company_id, from_seq, to_seq, ok, problem, kind, duration_ms, problem_seq)
  VALUES (p_company_id, v_from, v_to, v_ok, v_problem,
          CASE WHEN p_kind IN ('nightly', 'weekly_full', 'manual') THEN p_kind ELSE 'manual' END,
          (extract(epoch FROM clock_timestamp() - v_started) * 1000)::int, v_problem_seq)
  RETURNING * INTO v_result;
  RETURN v_result;
END
$$;
GRANT EXECUTE ON FUNCTION app.verify_activity_log_chain(uuid, bigint, text) TO app_api, app_worker;

-- ---- Indexes (on the parent: every month gets them) ----
CREATE INDEX idx_activity_log_company_time_seq ON app.activity_log (company_id, occurred_at DESC, seq DESC);
CREATE INDEX idx_activity_log_company_actor ON app.activity_log (company_id, actor_user_id, occurred_at DESC);
CREATE INDEX idx_activity_log_company_branch ON app.activity_log (company_id, branch_id, occurred_at DESC);
CREATE INDEX idx_activity_log_company_module ON app.activity_log (company_id, module, occurred_at DESC);
CREATE INDEX idx_activity_log_summary_trgm ON app.activity_log USING gin (summary gin_trgm_ops);

-- ---- A broken chain is told to administrators; it cannot be muted ----
INSERT INTO app.notification_events (key, module, label, who, sort_order, required, default_in_app)
VALUES ('activity_chain_broken', 'settings', 'The activity log failed its integrity check', 'People who can export the activity log', 72, true, true);
UPDATE app.notification_events SET handheld_ok = false WHERE key = 'activity_chain_broken';
INSERT INTO app.notification_rules (company_id, event_key, email, in_app, handheld)
SELECT c.id, 'activity_chain_broken', true, true, false FROM app.companies c
ON CONFLICT (company_id, event_key) DO NOTHING;
