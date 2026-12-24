-- ============================================================================
-- Migration 0072: Seed ALL System Prerequisite / Baseline Tables for Every
--   Active Organization (zero blocked workflows across all 10 demo orgs).
-- Clones baseline config from ACME-UAE (never touches ACME-UAE itself).
-- 100% additive & idempotent.
-- ============================================================================

DO $$
DECLARE
  v_ref uuid;
  v_comp RECORD;
  v_admin_role_id uuid;
  v_tt RECORD;
  v_new_tt_id uuid;
  v_zpl RECORD;
  v_cat RECORD;
  v_mfg_id uuid;
  v_idx int := 0;
  v_prefix text;
  v_branch_id uuid;
BEGIN
  SELECT id INTO v_ref FROM app.companies WHERE code = 'ACME-UAE' LIMIT 1;
  IF v_ref IS NULL THEN
    RAISE NOTICE 'Reference company ACME-UAE not found; skipping 0072.';
    RETURN;
  END IF;

  FOR v_comp IN
    SELECT id, code, name, industry_config
      FROM app.companies
     WHERE is_active = true AND id <> v_ref
     ORDER BY (industry_config->>'demoOrder')::int NULLS LAST, created_at ASC
  LOOP
    v_idx := v_idx + 1;
    SELECT id INTO v_admin_role_id FROM app.roles WHERE company_id = v_comp.id AND name = 'Company Admin' LIMIT 1;
    SELECT id INTO v_branch_id FROM app.branches WHERE company_id = v_comp.id ORDER BY created_at ASC LIMIT 1;

    -- 1. lookup_values (38 standard statuses, conditions, transfer/disposal/missing/write-off reasons)
    INSERT INTO app.lookup_values (
      company_id, list_type, code, label, colour, sort_order, is_system, is_active
    )
    SELECT v_comp.id, lv.list_type, lv.code, lv.label, lv.colour, lv.sort_order, lv.is_system, lv.is_active
      FROM app.lookup_values lv
     WHERE lv.company_id = v_ref
    ON CONFLICT (company_id, list_type, code) DO NOTHING;

    -- 2. numbering_rules (11 sequential patterns starting cleanly at 1001 or 1)
    INSERT INTO app.numbering_rules (
      company_id, id_kind, branch_id, pattern, next_value, reset_period
    )
    SELECT v_comp.id, nr.id_kind, NULL, nr.pattern, 1, nr.reset_period
      FROM app.numbering_rules nr
     WHERE nr.company_id = v_ref
       AND nr.branch_id IS NULL
       AND NOT EXISTS (
         SELECT 1 FROM app.numbering_rules x
          WHERE x.company_id = v_comp.id AND x.id_kind = nr.id_kind AND x.branch_id IS NULL
       );

    -- 3. epc_sequences (unique prefix per company so EPCs never collide across tenants)
    IF NOT EXISTS (SELECT 1 FROM app.epc_sequences WHERE company_id = v_comp.id) THEN
      v_prefix := 'E2801160' || lpad(to_hex(v_idx + 1), 4, '0');
      INSERT INTO app.epc_sequences (company_id, scheme, prefix_hex, next_serial)
      VALUES (v_comp.id, 'company_prefix_serial', upper(v_prefix), 1);
    END IF;

    -- 4. location_level_names (5 hierarchy levels)
    INSERT INTO app.location_level_names (company_id, level, name)
    SELECT v_comp.id, lln.level, lln.name
      FROM app.location_level_names lln
     WHERE lln.company_id = v_ref
    ON CONFLICT (company_id, level) DO NOTHING;

    -- 5. gl_accounts (7 fixed-asset GL accounts)
    INSERT INTO app.gl_accounts (company_id, code, name, type, external_ref, is_active)
    SELECT v_comp.id, g.code, g.name, g.type, g.external_ref, g.is_active
      FROM app.gl_accounts g
     WHERE g.company_id = v_ref
    ON CONFLICT (company_id, code) DO NOTHING;

    -- 6. tag_types (7 standard tag types)
    INSERT INTO app.tag_types (
      company_id, code, name, surface, width_mm, height_mm, chip,
      epc_bits, user_memory_bits, supports_lock, notes, is_active, epc_prefixes
    )
    SELECT v_comp.id, tt.code, tt.name, tt.surface, tt.width_mm, tt.height_mm, tt.chip,
           tt.epc_bits, tt.user_memory_bits, tt.supports_lock, tt.notes, tt.is_active, tt.epc_prefixes
      FROM app.tag_types tt
     WHERE tt.company_id = v_ref
    ON CONFLICT (company_id, code) DO NOTHING;

    -- 7. zpl_templates (2 starter label templates mapped to this company's tag_types)
    FOR v_zpl IN
      SELECT zt.*, tt.code AS tt_code
        FROM app.zpl_templates zt
        LEFT JOIN app.tag_types tt ON tt.id = zt.tag_type_id
       WHERE zt.company_id = v_ref AND zt.is_current = true
    LOOP
      SELECT id INTO v_new_tt_id
        FROM app.tag_types
       WHERE company_id = v_comp.id AND code = v_zpl.tt_code
       LIMIT 1;

      IF NOT EXISTS (
        SELECT 1 FROM app.zpl_templates WHERE company_id = v_comp.id AND name = v_zpl.name
      ) THEN
        INSERT INTO app.zpl_templates (
          company_id, tag_type_id, name, version_number, body, placeholders,
          dpi, label_width_dots, label_height_dots, encodes_epc, is_current,
          safety_check, is_example, notes
        ) VALUES (
          v_comp.id, v_new_tt_id, v_zpl.name, 1, v_zpl.body, v_zpl.placeholders,
          v_zpl.dpi, v_zpl.label_width_dots, v_zpl.label_height_dots, v_zpl.encodes_epc, true,
          v_zpl.safety_check, v_zpl.is_example, v_zpl.notes
        );
      END IF;
    END LOOP;

    -- 8. approval_rules (transfer, disposal, write_off using this company's Company Admin role)
    IF v_admin_role_id IS NOT NULL THEN
      FOR v_tt IN SELECT unnest(ARRAY['transfer', 'disposal', 'write_off']) AS entity LOOP
        IF NOT EXISTS (
          SELECT 1 FROM app.approval_rules
           WHERE company_id = v_comp.id AND entity_type = v_tt.entity::app.approval_entity AND COALESCE(min_value, 0) = 0
        ) THEN
          INSERT INTO app.approval_rules (
            company_id, entity_type, min_value, steps, requires_two_people
          ) VALUES (
            v_comp.id,
            v_tt.entity::app.approval_entity,
            0,
            jsonb_build_array(jsonb_build_object('step', 1, 'role_id', v_admin_role_id::text)),
            false
          );
        END IF;
      END LOOP;
    END IF;

    -- 9. notification_rules (29 default rules)
    INSERT INTO app.notification_rules (
      company_id, event_key, email, in_app, handheld, recipient_role_ids
    )
    SELECT v_comp.id, nr.event_key, nr.email, nr.in_app, nr.handheld, '{}'::uuid[]
      FROM app.notification_rules nr
     WHERE nr.company_id = v_ref
    ON CONFLICT (company_id, event_key) DO NOTHING;

    -- 10. cost_centres (3 clean operational cost centres per company)
    INSERT INTO app.cost_centres (company_id, code, name, is_active)
    VALUES
      (v_comp.id, v_comp.code || '-OPS', 'Core Operations', true),
      (v_comp.id, v_comp.code || '-ADM', 'Administration & HQ', true),
      (v_comp.id, v_comp.code || '-CAP', 'Capital Projects', true)
    ON CONFLICT (company_id, code) DO NOTHING;

    -- 11. activity_log_chain_state (initialize hash chain state if missing)
    INSERT INTO app.activity_log_chain_state (company_id, last_seq, last_hash)
    VALUES (v_comp.id, 0, repeat('0', 64))
    ON CONFLICT (company_id) DO NOTHING;

    -- 12. Seed 1 default sub-category per existing category so Create Asset sub-category dropdowns are ready
    FOR v_cat IN SELECT id, code, name FROM app.categories WHERE company_id = v_comp.id AND is_active = true LOOP
      INSERT INTO app.sub_categories (company_id, category_id, code, name, is_active)
      VALUES (v_comp.id, v_cat.id, v_cat.code || '-GEN', 'General ' || v_cat.name, true)
      ON CONFLICT (company_id, category_id, code) DO NOTHING;
    END LOOP;

    -- 13. Seed 1 baseline manufacturer + model per company (derived from first asset or generic OEM)
    INSERT INTO app.manufacturers (company_id, name, is_active)
    VALUES (v_comp.id, 'Standard OEM', true)
    ON CONFLICT DO NOTHING;

    SELECT id INTO v_mfg_id FROM app.manufacturers WHERE company_id = v_comp.id ORDER BY created_at ASC LIMIT 1;
    IF v_mfg_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM app.models WHERE company_id = v_comp.id) THEN
      INSERT INTO app.models (company_id, manufacturer_id, name, is_active)
      VALUES (v_comp.id, v_mfg_id, 'Standard Series', true);
    END IF;
  END LOOP;
END $$;
