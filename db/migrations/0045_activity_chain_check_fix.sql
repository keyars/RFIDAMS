-- Migration 0045: the end-of-chain check must not trip on an entry written while the check runs
CREATE OR REPLACE FUNCTION app.verify_activity_log_chain(p_company_id uuid, p_from_seq bigint DEFAULT NULL, p_kind text DEFAULT 'manual')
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

  -- Entries missing at the very end: the chain state says there are more, but the next one is not there
  IF v_ok AND v_to > 0 THEN
    IF EXISTS (SELECT 1 FROM app.activity_log_chain_state s WHERE s.company_id = p_company_id AND s.last_seq > v_to)
       AND NOT EXISTS (SELECT 1 FROM app.activity_log WHERE company_id = p_company_id AND seq = v_to + 1) THEN
      v_ok := false; v_problem := 'gap'; v_problem_seq := v_to + 1;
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
