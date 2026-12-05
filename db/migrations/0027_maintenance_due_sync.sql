-- ============================================================================
-- Migration 0027: Keep per-asset maintenance due dates in step with a schedule
-- ============================================================================

-- Adds newly matching assets (spreading their first due date over one interval) and
-- drops assets that no longer match. Safe to run at any time. Callers need company-wide
-- asset visibility (app.scope_all) or rows of other branches would be dropped.
CREATE FUNCTION app.sync_maintenance_due(p_schedule_id uuid)
RETURNS integer
LANGUAGE plpgsql AS $$
DECLARE
  s app.maintenance_schedules;
  v_added integer;
BEGIN
  SELECT * INTO s FROM app.maintenance_schedules WHERE id = p_schedule_id;
  IF NOT FOUND THEN RETURN 0; END IF;

  IF NOT s.is_active THEN
    DELETE FROM app.maintenance_due WHERE schedule_id = s.id;
    RETURN 0;
  END IF;

  DELETE FROM app.maintenance_due d
   USING app.assets a
   WHERE d.schedule_id = s.id AND a.id = d.asset_id
     AND (NOT a.is_active OR a.status = 'disposed'
          OR s.target_id IS DISTINCT FROM (CASE s.target_type WHEN 'category' THEN a.category_id WHEN 'sub_category' THEN a.sub_category_id ELSE a.id END));

  INSERT INTO app.maintenance_due (company_id, schedule_id, asset_id, next_due_date)
  SELECT s.company_id, s.id, a.id,
         GREATEST(s.next_due_date, current_date) + ((row_number() OVER (ORDER BY a.asset_code) - 1) % LEAST(s.every_days, 90))::int
    FROM app.assets a
   WHERE a.company_id = s.company_id AND a.is_active AND a.status <> 'disposed'
     AND (CASE s.target_type WHEN 'category' THEN a.category_id = s.target_id
                             WHEN 'sub_category' THEN a.sub_category_id = s.target_id
                             ELSE a.id = s.target_id END)
     AND NOT EXISTS (SELECT 1 FROM app.maintenance_due d WHERE d.schedule_id = s.id AND d.asset_id = a.id);
  GET DIAGNOSTICS v_added = ROW_COUNT;
  RETURN v_added;
END
$$;

GRANT EXECUTE ON FUNCTION app.sync_maintenance_due(uuid) TO app_api, app_worker;
