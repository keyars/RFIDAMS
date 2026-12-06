-- Migration 0048: watchlist row function: look the listed locations up by key
-- The location test looked at every location for every asset; it now looks up only the locations on the list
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
                       WHERE l.id = ANY (ARRAY(SELECT jsonb_array_elements_text(w.filter->'locationIds')::uuid)) AND a.location_path <@ l.path))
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
