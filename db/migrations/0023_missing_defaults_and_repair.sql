-- ============================================================================
-- Migration 0023: Seed Missing defaults and repair inconsistent case data
-- Reference: docs/plans/missing_implementation_plan.md §6
-- ============================================================================

SELECT app.seed_missing_defaults(id) FROM app.companies;

-- "Watching" is now worked out from the watchlists, not stored.
UPDATE app.missing_cases SET status = 'missing' WHERE status = 'watching';

-- "Write-off requested" without a request cannot be approved or cancelled.
UPDATE app.missing_cases SET status = 'missing' WHERE status = 'write_off_requested' AND disposal_id IS NULL;

UPDATE app.assets a
   SET missing_since = mc.missing_since
  FROM app.missing_cases mc
 WHERE mc.asset_id = a.id AND mc.status IN ('missing', 'watching', 'write_off_requested') AND a.missing_since IS NULL;

-- Watchlist filters: branch / category codes become ids.
UPDATE app.watchlists w
   SET filter = jsonb_strip_nulls(jsonb_build_object(
         'branchIds', (SELECT jsonb_agg(b.id) FROM app.branches b
                        WHERE b.company_id = w.company_id AND b.code = w.filter->>'branch'),
         'categoryIds', (SELECT jsonb_agg(c.id) FROM app.categories c
                          WHERE c.company_id = w.company_id AND c.code = w.filter->>'category'),
         'minBookValue', w.filter->'min_book_value'))
 WHERE w.mode = 'filter' AND w.filter ?| ARRAY['branch', 'category', 'min_book_value', 'status'];
