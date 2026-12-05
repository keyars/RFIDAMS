-- ============================================================================
-- Migration 0022: Missing assets, watchlists and write-offs (live)
-- Reference: docs/plans/missing_implementation_plan.md §6
-- ============================================================================

ALTER TABLE app.missing_cases
  ADD COLUMN previous_status text,
  ADD COLUMN reaudit_task_id uuid REFERENCES app.audit_tasks(id) ON DELETE SET NULL,
  ADD COLUMN recovery_note text;

CREATE INDEX idx_missing_cases_recovered ON app.missing_cases (company_id, recovered_at DESC) WHERE status = 'recovered';
CREATE INDEX idx_missing_cases_disposal ON app.missing_cases (disposal_id) WHERE disposal_id IS NOT NULL;

ALTER TABLE app.watchlists
  ADD COLUMN alert_branch_manager boolean NOT NULL DEFAULT false;

ALTER TABLE app.watchlist_hits
  ADD COLUMN session_id uuid REFERENCES app.scan_sessions(id) ON DELETE SET NULL,
  ADD COLUMN source text NOT NULL DEFAULT 'lookup' CHECK (source IN ('audit', 'tagging', 'move', 'find', 'lookup')),
  ADD COLUMN marked_recovered boolean NOT NULL DEFAULT false;

CREATE INDEX idx_watchlist_hits_list_asset ON app.watchlist_hits (watchlist_id, asset_id);
CREATE INDEX idx_watchlist_hits_asset_seen ON app.watchlist_hits (asset_id, seen_at DESC);

ALTER TABLE app.disposals
  ADD COLUMN branch_id uuid REFERENCES app.branches(id) ON DELETE RESTRICT;

-- Cannot be used until this transaction commits; 0023 does the seeding.
ALTER TYPE app.id_kind ADD VALUE IF NOT EXISTS 'write_off';

-- Single definition of "is this asset on this watchlist".
-- Fixed lists match their asset ids; filter lists match open missing cases.
CREATE OR REPLACE FUNCTION app.watchlist_has_asset(w app.watchlists, a app.assets)
RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT CASE
    WHEN w.mode = 'assets' THEN a.id = ANY (w.asset_ids)
    ELSE
      EXISTS (
        SELECT 1 FROM app.missing_cases mc
         WHERE mc.asset_id = a.id
           AND mc.status IN ('missing', 'watching', 'write_off_requested')
           AND (w.filter->>'minDaysMissing' IS NULL
                OR mc.missing_since <= now() - make_interval(days => (w.filter->>'minDaysMissing')::int))
      )
      AND (jsonb_array_length(COALESCE(w.filter->'branchIds', '[]'::jsonb)) = 0
           OR (w.filter->'branchIds') ? a.branch_id::text)
      AND (jsonb_array_length(COALESCE(w.filter->'locationIds', '[]'::jsonb)) = 0
           OR EXISTS (SELECT 1 FROM app.locations l
                       WHERE (w.filter->'locationIds') ? l.id::text AND a.location_path <@ l.path))
      AND (jsonb_array_length(COALESCE(w.filter->'categoryIds', '[]'::jsonb)) = 0
           OR (w.filter->'categoryIds') ? a.category_id::text)
      AND (jsonb_array_length(COALESCE(w.filter->'subCategoryIds', '[]'::jsonb)) = 0
           OR (w.filter->'subCategoryIds') ? COALESCE(a.sub_category_id::text, ''))
      AND (jsonb_array_length(COALESCE(w.filter->'manufacturerIds', '[]'::jsonb)) = 0
           OR (w.filter->'manufacturerIds') ? COALESCE(a.manufacturer_id::text, ''))
      AND (w.filter->>'minBookValue' IS NULL OR a.book_value >= (w.filter->>'minBookValue')::numeric)
      AND (w.filter->>'maxBookValue' IS NULL OR a.book_value <= (w.filter->>'maxBookValue')::numeric)
      AND (NOT COALESCE(w.filter, '{}'::jsonb) ? 'custom' OR a.custom @> (w.filter->'custom'))
  END
$$;

-- Per-company defaults for this module. Safe to run more than once.
CREATE OR REPLACE FUNCTION app.seed_missing_defaults(p_company_id uuid)
RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_bm uuid;
  v_finance uuid;
BEGIN
  UPDATE app.companies
     SET settings = jsonb_set(
           settings, '{missing}',
           '{"age_bucket_days":[7,30,90],"writeoff_suggest_after_days":30,"default_watch_days":30,"hit_dedupe_minutes":10,"live_refresh_seconds":15}'::jsonb)
   WHERE id = p_company_id AND NOT settings ? 'missing';

  INSERT INTO app.numbering_rules (company_id, id_kind, branch_id, pattern, next_value, reset_period)
  VALUES (p_company_id, 'write_off', NULL, 'WO-{seq:4}', 1, 'never')
  ON CONFLICT DO NOTHING;

  SELECT id INTO v_bm FROM app.roles WHERE company_id = p_company_id AND name = 'Branch Manager';
  SELECT id INTO v_finance FROM app.roles WHERE company_id = p_company_id AND name = 'Finance';

  IF v_bm IS NOT NULL THEN
    INSERT INTO app.role_permissions (company_id, role_id, permission_key, level)
    VALUES (p_company_id, v_bm, 'writeoff.approve', 'own_branches')
    ON CONFLICT (role_id, permission_key) DO NOTHING;
  END IF;

  IF v_bm IS NOT NULL AND v_finance IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM app.approval_rules WHERE company_id = p_company_id AND entity_type = 'write_off') THEN
    INSERT INTO app.approval_rules (company_id, entity_type, min_value, steps, requires_two_people)
    VALUES (p_company_id, 'write_off', 0,
            jsonb_build_array(
              jsonb_build_object('step', 1, 'role_id', v_bm),
              jsonb_build_object('step', 2, 'role_id', v_finance)),
            true);
  END IF;
END
$$;

-- New companies get the module defaults too.
ALTER FUNCTION app.seed_company_defaults(uuid) RENAME TO seed_company_defaults_core;

CREATE FUNCTION app.seed_company_defaults(p_company_id uuid)
RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  PERFORM app.seed_company_defaults_core(p_company_id);
  PERFORM app.seed_missing_defaults(p_company_id);
END
$$;

GRANT EXECUTE ON FUNCTION
  app.watchlist_has_asset(app.watchlists, app.assets),
  app.seed_missing_defaults(uuid),
  app.seed_company_defaults(uuid)
TO app_api, app_worker;
GRANT EXECUTE ON FUNCTION app.watchlist_has_asset(app.watchlists, app.assets) TO app_readonly;
