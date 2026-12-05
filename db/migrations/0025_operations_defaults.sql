-- ============================================================================
-- Migration 0025: Operations defaults (settings, approval chains, permissions, numbering)
-- ============================================================================

-- Safe to run more than once. Approval rules need the company's roles to exist.
CREATE OR REPLACE FUNCTION app.seed_operations_defaults(p_company_id uuid)
RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_bm uuid;
  v_finance uuid;
BEGIN
  UPDATE app.companies
     SET settings = jsonb_set(
           settings, '{operations}',
           '{"default_checkout_days":14,"due_soon_days":7,"transfer_overdue_days":7,"maintenance_due_soon_days":7,"contract_warning_days":90,"live_refresh_seconds":30}'::jsonb)
   WHERE id = p_company_id AND NOT settings ? 'operations';

  INSERT INTO app.lookup_values (company_id, list_type, code, label, colour, sort_order, is_system)
  VALUES (p_company_id, 'asset_status', 'in_transit', 'In transit', '#9A3A06', 35, true)
  ON CONFLICT DO NOTHING;

  SELECT id INTO v_bm FROM app.roles WHERE company_id = p_company_id AND name = 'Branch Manager';
  SELECT id INTO v_finance FROM app.roles WHERE company_id = p_company_id AND name = 'Finance';

  IF v_bm IS NOT NULL THEN
    INSERT INTO app.role_permissions (company_id, role_id, permission_key, level)
    VALUES (p_company_id, v_bm, 'disposal.approve', 'own_branches')
    ON CONFLICT (role_id, permission_key) DO NOTHING;

    IF NOT EXISTS (SELECT 1 FROM app.approval_rules WHERE company_id = p_company_id AND entity_type = 'transfer') THEN
      INSERT INTO app.approval_rules (company_id, entity_type, min_value, steps, requires_two_people)
      VALUES (p_company_id, 'transfer', 0, jsonb_build_array(jsonb_build_object('step', 1, 'role_id', v_bm)), true);
    END IF;

    IF v_finance IS NOT NULL AND NOT EXISTS (SELECT 1 FROM app.approval_rules WHERE company_id = p_company_id AND entity_type = 'disposal') THEN
      INSERT INTO app.approval_rules (company_id, entity_type, min_value, steps, requires_two_people)
      VALUES (p_company_id, 'disposal', 0,
              jsonb_build_array(jsonb_build_object('step', 1, 'role_id', v_bm), jsonb_build_object('step', 2, 'role_id', v_finance)),
              true);
    END IF;
  END IF;

  -- Request numbers match the design (DS-0412); only change the untouched default
  UPDATE app.numbering_rules SET pattern = 'DS-{seq:4}'
   WHERE company_id = p_company_id AND id_kind = 'disposal' AND pattern = 'DSP-{seq:4}';
END
$$;

CREATE OR REPLACE FUNCTION app.seed_company_defaults(p_company_id uuid)
RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  PERFORM app.seed_company_defaults_core(p_company_id);
  PERFORM app.seed_missing_defaults(p_company_id);
  PERFORM app.seed_operations_defaults(p_company_id);
END
$$;

GRANT EXECUTE ON FUNCTION app.seed_operations_defaults(uuid) TO app_api, app_worker;

SELECT app.seed_operations_defaults(id) FROM app.companies;
