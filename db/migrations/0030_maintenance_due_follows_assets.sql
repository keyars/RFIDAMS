-- ============================================================================
-- Migration 0030: Assets join and leave maintenance schedules by themselves
-- ============================================================================

CREATE FUNCTION app.maintenance_due_from_asset() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT NEW.is_active OR NEW.status = 'disposed' THEN
    DELETE FROM app.maintenance_due WHERE asset_id = NEW.id;
    RETURN NEW;
  END IF;

  DELETE FROM app.maintenance_due d
   USING app.maintenance_schedules s
   WHERE d.asset_id = NEW.id AND s.id = d.schedule_id
     AND s.target_id IS DISTINCT FROM (CASE s.target_type WHEN 'category' THEN NEW.category_id WHEN 'sub_category' THEN NEW.sub_category_id ELSE NEW.id END);

  -- A newly matching asset is first due one interval from now
  INSERT INTO app.maintenance_due (company_id, schedule_id, asset_id, next_due_date)
  SELECT NEW.company_id, s.id, NEW.id, current_date + s.every_days
    FROM app.maintenance_schedules s
   WHERE s.company_id = NEW.company_id AND s.is_active
     AND s.target_id = (CASE s.target_type WHEN 'category' THEN NEW.category_id WHEN 'sub_category' THEN NEW.sub_category_id ELSE NEW.id END)
  ON CONFLICT (schedule_id, asset_id) DO NOTHING;
  RETURN NEW;
END
$$;

CREATE TRIGGER trg_assets_maintenance_due_insert AFTER INSERT ON app.assets
  FOR EACH ROW EXECUTE FUNCTION app.maintenance_due_from_asset();

CREATE TRIGGER trg_assets_maintenance_due_update AFTER UPDATE OF category_id, sub_category_id, is_active, status ON app.assets
  FOR EACH ROW
  WHEN (OLD.category_id IS DISTINCT FROM NEW.category_id
     OR OLD.sub_category_id IS DISTINCT FROM NEW.sub_category_id
     OR OLD.is_active IS DISTINCT FROM NEW.is_active
     OR (OLD.status = 'disposed') IS DISTINCT FROM (NEW.status = 'disposed'))
  EXECUTE FUNCTION app.maintenance_due_from_asset();

GRANT EXECUTE ON FUNCTION app.maintenance_due_from_asset() TO app_api, app_worker;
