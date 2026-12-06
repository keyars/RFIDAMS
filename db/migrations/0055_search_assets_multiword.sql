-- Fast asset search (multi-word search: the category and place lookups run once, not once per asset).
-- Row security cannot use the trigram indexes for ILIKE (the LIKE operators are not "leakproof"), so under it
-- every contains-search reads the whole asset table. These two functions run as their owner and apply, by hand,
-- exactly the two rules of the assets policies (company, and branch scope through the place of the asset),
-- reading the same session values the policies read. They return only ids; the API then reads the rows
-- under row security again, so a row the person may not see is dropped there as well.

CREATE OR REPLACE FUNCTION app.search_assets_ids(
  p_tier int, p_like text[], p_codeish boolean[], p_multi boolean, p_exact text[], p_prefix text, p_word text,
  p_branch uuid, p_exclude uuid[], p_limit int)
RETURNS TABLE (id uuid)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = app, public, pg_temp SET plan_cache_mode = force_custom_plan AS $$
BEGIN
  IF p_tier = 0 THEN
    -- exact code, barcode, RFID number or serial number (removed assets too)
    RETURN QUERY SELECT a.id FROM app.assets a
     WHERE a.company_id = app.current_company_id()
    AND (app.current_scope_all() OR a.location_path <@ ANY (app.current_scope_paths()))
    AND (p_branch IS NULL OR a.branch_id = p_branch)
       AND (a.asset_code = ANY (p_exact) OR a.barcode_value = ANY (p_exact) OR a.current_epc = ANY (p_exact) OR a.serial_number = ANY (p_exact))
       AND a.id <> ALL (p_exclude)
     ORDER BY a.updated_at DESC, a.id LIMIT p_limit;
  ELSIF p_tier = 1 THEN
    RETURN QUERY SELECT a.id FROM app.assets a
     WHERE a.company_id = app.current_company_id()
    AND (app.current_scope_all() OR a.location_path <@ ANY (app.current_scope_paths()))
    AND (p_branch IS NULL OR a.branch_id = p_branch) AND a.is_active
       AND a.asset_code ILIKE p_prefix
       AND (p_like[1] IS NULL OR a.asset_code ILIKE p_like[1] OR a.name ILIKE p_like[1] OR a.serial_number ILIKE p_like[1]
        OR (coalesce(p_codeish[1], false) AND (a.barcode_value ILIKE p_like[1] OR a.current_epc ILIKE p_like[1]))
        OR (p_multi AND (a.category_id = ANY (ARRAY(SELECT c.id FROM app.categories c WHERE c.company_id = app.current_company_id() AND c.name ILIKE p_like[1] LIMIT 20))
                      OR a.location_id = ANY (ARRAY(SELECT l.id FROM app.locations l WHERE l.company_id = app.current_company_id() AND (l.name ILIKE p_like[1] OR l.code ILIKE p_like[1]) LIMIT 60)))))
    AND (p_like[2] IS NULL OR a.asset_code ILIKE p_like[2] OR a.name ILIKE p_like[2] OR a.serial_number ILIKE p_like[2]
        OR (coalesce(p_codeish[2], false) AND (a.barcode_value ILIKE p_like[2] OR a.current_epc ILIKE p_like[2]))
        OR (p_multi AND (a.category_id = ANY (ARRAY(SELECT c.id FROM app.categories c WHERE c.company_id = app.current_company_id() AND c.name ILIKE p_like[2] LIMIT 20))
                      OR a.location_id = ANY (ARRAY(SELECT l.id FROM app.locations l WHERE l.company_id = app.current_company_id() AND (l.name ILIKE p_like[2] OR l.code ILIKE p_like[2]) LIMIT 60)))))
    AND (p_like[3] IS NULL OR a.asset_code ILIKE p_like[3] OR a.name ILIKE p_like[3] OR a.serial_number ILIKE p_like[3]
        OR (coalesce(p_codeish[3], false) AND (a.barcode_value ILIKE p_like[3] OR a.current_epc ILIKE p_like[3]))
        OR (p_multi AND (a.category_id = ANY (ARRAY(SELECT c.id FROM app.categories c WHERE c.company_id = app.current_company_id() AND c.name ILIKE p_like[3] LIMIT 20))
                      OR a.location_id = ANY (ARRAY(SELECT l.id FROM app.locations l WHERE l.company_id = app.current_company_id() AND (l.name ILIKE p_like[3] OR l.code ILIKE p_like[3]) LIMIT 60)))))
       AND a.id <> ALL (p_exclude)
     ORDER BY a.updated_at DESC, a.id LIMIT p_limit;
  ELSIF p_tier = 2 THEN
    IF p_multi THEN
      RETURN QUERY SELECT a.id FROM app.assets a
       WHERE a.company_id = app.current_company_id()
    AND (app.current_scope_all() OR a.location_path <@ ANY (app.current_scope_paths()))
    AND (p_branch IS NULL OR a.branch_id = p_branch) AND a.is_active
         AND a.name ILIKE p_like[1] AND (p_like[2] IS NULL OR a.name ILIKE p_like[2]) AND (p_like[3] IS NULL OR a.name ILIKE p_like[3])
         AND a.id <> ALL (p_exclude)
       ORDER BY a.updated_at DESC, a.id LIMIT p_limit;
    ELSE
      RETURN QUERY SELECT a.id FROM app.assets a
       WHERE a.company_id = app.current_company_id()
    AND (app.current_scope_all() OR a.location_path <@ ANY (app.current_scope_paths()))
    AND (p_branch IS NULL OR a.branch_id = p_branch) AND a.is_active
         AND (a.name ILIKE p_prefix OR a.name ILIKE p_word)
         AND a.id <> ALL (p_exclude)
       ORDER BY a.updated_at DESC, a.id LIMIT p_limit;
    END IF;
  ELSE
    RETURN QUERY SELECT a.id FROM app.assets a
     WHERE a.company_id = app.current_company_id()
    AND (app.current_scope_all() OR a.location_path <@ ANY (app.current_scope_paths()))
    AND (p_branch IS NULL OR a.branch_id = p_branch) AND a.is_active
       AND (p_like[1] IS NULL OR a.asset_code ILIKE p_like[1] OR a.name ILIKE p_like[1] OR a.serial_number ILIKE p_like[1]
        OR (coalesce(p_codeish[1], false) AND (a.barcode_value ILIKE p_like[1] OR a.current_epc ILIKE p_like[1]))
        OR (p_multi AND (a.category_id = ANY (ARRAY(SELECT c.id FROM app.categories c WHERE c.company_id = app.current_company_id() AND c.name ILIKE p_like[1] LIMIT 20))
                      OR a.location_id = ANY (ARRAY(SELECT l.id FROM app.locations l WHERE l.company_id = app.current_company_id() AND (l.name ILIKE p_like[1] OR l.code ILIKE p_like[1]) LIMIT 60)))))
    AND (p_like[2] IS NULL OR a.asset_code ILIKE p_like[2] OR a.name ILIKE p_like[2] OR a.serial_number ILIKE p_like[2]
        OR (coalesce(p_codeish[2], false) AND (a.barcode_value ILIKE p_like[2] OR a.current_epc ILIKE p_like[2]))
        OR (p_multi AND (a.category_id = ANY (ARRAY(SELECT c.id FROM app.categories c WHERE c.company_id = app.current_company_id() AND c.name ILIKE p_like[2] LIMIT 20))
                      OR a.location_id = ANY (ARRAY(SELECT l.id FROM app.locations l WHERE l.company_id = app.current_company_id() AND (l.name ILIKE p_like[2] OR l.code ILIKE p_like[2]) LIMIT 60)))))
    AND (p_like[3] IS NULL OR a.asset_code ILIKE p_like[3] OR a.name ILIKE p_like[3] OR a.serial_number ILIKE p_like[3]
        OR (coalesce(p_codeish[3], false) AND (a.barcode_value ILIKE p_like[3] OR a.current_epc ILIKE p_like[3]))
        OR (p_multi AND (a.category_id = ANY (ARRAY(SELECT c.id FROM app.categories c WHERE c.company_id = app.current_company_id() AND c.name ILIKE p_like[3] LIMIT 20))
                      OR a.location_id = ANY (ARRAY(SELECT l.id FROM app.locations l WHERE l.company_id = app.current_company_id() AND (l.name ILIKE p_like[3] OR l.code ILIKE p_like[3]) LIMIT 60)))))
       AND a.id <> ALL (p_exclude)
     ORDER BY a.updated_at DESC, a.id LIMIT p_limit;
  END IF;
END $$;

CREATE OR REPLACE FUNCTION app.search_assets_count(p_like text[], p_codeish boolean[], p_multi boolean, p_branch uuid)
RETURNS int
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = app, public, pg_temp SET plan_cache_mode = force_custom_plan AS $$
BEGIN
  RETURN (SELECT count(*)::int FROM (
    SELECT 1 FROM app.assets a
     WHERE a.company_id = app.current_company_id()
    AND (app.current_scope_all() OR a.location_path <@ ANY (app.current_scope_paths()))
    AND (p_branch IS NULL OR a.branch_id = p_branch) AND a.is_active
       AND (p_like[1] IS NULL OR a.asset_code ILIKE p_like[1] OR a.name ILIKE p_like[1] OR a.serial_number ILIKE p_like[1]
        OR (coalesce(p_codeish[1], false) AND (a.barcode_value ILIKE p_like[1] OR a.current_epc ILIKE p_like[1]))
        OR (p_multi AND (a.category_id = ANY (ARRAY(SELECT c.id FROM app.categories c WHERE c.company_id = app.current_company_id() AND c.name ILIKE p_like[1] LIMIT 20))
                      OR a.location_id = ANY (ARRAY(SELECT l.id FROM app.locations l WHERE l.company_id = app.current_company_id() AND (l.name ILIKE p_like[1] OR l.code ILIKE p_like[1]) LIMIT 60)))))
    AND (p_like[2] IS NULL OR a.asset_code ILIKE p_like[2] OR a.name ILIKE p_like[2] OR a.serial_number ILIKE p_like[2]
        OR (coalesce(p_codeish[2], false) AND (a.barcode_value ILIKE p_like[2] OR a.current_epc ILIKE p_like[2]))
        OR (p_multi AND (a.category_id = ANY (ARRAY(SELECT c.id FROM app.categories c WHERE c.company_id = app.current_company_id() AND c.name ILIKE p_like[2] LIMIT 20))
                      OR a.location_id = ANY (ARRAY(SELECT l.id FROM app.locations l WHERE l.company_id = app.current_company_id() AND (l.name ILIKE p_like[2] OR l.code ILIKE p_like[2]) LIMIT 60)))))
    AND (p_like[3] IS NULL OR a.asset_code ILIKE p_like[3] OR a.name ILIKE p_like[3] OR a.serial_number ILIKE p_like[3]
        OR (coalesce(p_codeish[3], false) AND (a.barcode_value ILIKE p_like[3] OR a.current_epc ILIKE p_like[3]))
        OR (p_multi AND (a.category_id = ANY (ARRAY(SELECT c.id FROM app.categories c WHERE c.company_id = app.current_company_id() AND c.name ILIKE p_like[3] LIMIT 20))
                      OR a.location_id = ANY (ARRAY(SELECT l.id FROM app.locations l WHERE l.company_id = app.current_company_id() AND (l.name ILIKE p_like[3] OR l.code ILIKE p_like[3]) LIMIT 60)))))
     LIMIT 1001) x);
END $$;

REVOKE ALL ON FUNCTION app.search_assets_ids(int, text[], boolean[], boolean, text[], text, text, uuid, uuid[], int) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.search_assets_count(text[], boolean[], boolean, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.search_assets_ids(int, text[], boolean[], boolean, text[], text, text, uuid, uuid[], int) TO app_api;
GRANT EXECUTE ON FUNCTION app.search_assets_count(text[], boolean[], boolean, uuid) TO app_api;
