-- ============================================================================
-- Migration 0036: Handheld housekeeping the API role may run
-- ============================================================================

-- Creates the coming monthly partitions and drops handheld telemetry older than six months.
-- SECURITY DEFINER because the API role must not hold table creation rights.
CREATE FUNCTION app.maintain_partitions()
RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = app, pg_catalog
AS $$
DECLARE
  v_part record;
  v_oldest text := 'device_telemetry_' || to_char((date_trunc('month', now() AT TIME ZONE 'UTC') - interval '6 months')::date, 'YYYY_MM');
  v_created integer;
BEGIN
  v_created := app.ensure_monthly_partitions(1, 3);
  FOR v_part IN
    SELECT c.relname FROM pg_inherits i JOIN pg_class c ON c.oid = i.inhrelid
     WHERE i.inhparent = 'app.device_telemetry'::regclass AND c.relname < v_oldest
  LOOP
    EXECUTE format('DROP TABLE app.%I', v_part.relname);
  END LOOP;
  RETURN v_created;
END
$$;

REVOKE ALL ON FUNCTION app.maintain_partitions() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.maintain_partitions() TO app_api, app_worker;
