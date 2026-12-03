-- ============================================================================
-- Migration 0015: Row-Level Security on EVERY table in app + Role Grants
-- Reference: docs/DATABASE.md §2, §20, §23 (step 15)
-- ============================================================================

-- 1. Enable and FORCE RLS on every base/partitioned table in schema app
DO $$
DECLARE
  v_tbl record;
BEGIN
  FOR v_tbl IN
    SELECT c.relname AS table_name
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'app'
       AND c.relkind IN ('r', 'p')
       AND NOT c.relispartition
     ORDER BY c.relname
  LOOP
    EXECUTE format('ALTER TABLE app.%I ENABLE ROW LEVEL SECURITY;', v_tbl.table_name);
    EXECUTE format('ALTER TABLE app.%I FORCE ROW LEVEL SECURITY;', v_tbl.table_name);
  END LOOP;
END
$$;

-- 2. Custom RLS policies for non-standard tables (companies, global reference tables, login_attempts)

-- 2a. companies: tenant isolation on id
CREATE POLICY companies_tenant ON app.companies
  USING (id = app.current_company_id())
  WITH CHECK (id = app.current_company_id());

-- 2b. permissions & report_definitions: global read-only reference tables
CREATE POLICY permissions_global_read ON app.permissions
  FOR SELECT
  USING (true);

CREATE POLICY report_definitions_global_read ON app.report_definitions
  FOR SELECT
  USING (true);

-- 2c. login_attempts: company_id may be NULL when login identifier is unknown
CREATE POLICY login_attempts_tenant_select ON app.login_attempts
  FOR SELECT
  USING (company_id = app.current_company_id());

CREATE POLICY login_attempts_tenant_insert ON app.login_attempts
  FOR INSERT
  WITH CHECK (company_id IS NULL OR company_id = app.current_company_id());

-- 3. Standard tenant isolation policy on every remaining table in app that has company_id
DO $$
DECLARE
  v_tbl record;
BEGIN
  FOR v_tbl IN
    SELECT c.relname AS table_name
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'company_id' AND NOT a.attisdropped
     WHERE n.nspname = 'app'
       AND c.relkind IN ('r', 'p')
       AND NOT c.relispartition
       AND c.relname NOT IN ('login_attempts')
     ORDER BY c.relname
  LOOP
    EXECUTE format(
      'CREATE POLICY %I ON app.%I USING (company_id = app.current_company_id()) WITH CHECK (company_id = app.current_company_id());',
      v_tbl.table_name || '_tenant',
      v_tbl.table_name
    );
  END LOOP;
END
$$;

-- 4. Restrictive branch / location scope policies (docs/DATABASE.md §20)
CREATE POLICY locations_scope ON app.locations
  AS RESTRICTIVE
  USING (
    app.current_scope_all()
    OR path <@ ANY (app.current_scope_paths())
  )
  WITH CHECK (
    app.current_scope_all()
    OR path <@ ANY (app.current_scope_paths())
  );

CREATE POLICY assets_scope ON app.assets
  AS RESTRICTIVE
  USING (
    app.current_scope_all()
    OR location_path <@ ANY (app.current_scope_paths())
  )
  WITH CHECK (
    app.current_scope_all()
    OR location_path <@ ANY (app.current_scope_paths())
  );

CREATE POLICY audit_tasks_scope ON app.audit_tasks
  AS RESTRICTIVE
  USING (
    app.current_scope_all()
    OR location_path <@ ANY (app.current_scope_paths())
  )
  WITH CHECK (
    app.current_scope_all()
    OR location_path <@ ANY (app.current_scope_paths())
  );

CREATE POLICY scan_sessions_scope ON app.scan_sessions
  AS RESTRICTIVE
  USING (
    app.current_scope_all()
    OR location_path <@ ANY (app.current_scope_paths())
  )
  WITH CHECK (
    app.current_scope_all()
    OR location_path <@ ANY (app.current_scope_paths())
  );

-- 5. Role grants (docs/DATABASE.md §2)

-- app_migrator: schema owner / DDL in CI migrations
GRANT ALL ON SCHEMA app, pgboss, archive TO app_migrator;
GRANT ALL ON ALL TABLES IN SCHEMA app, pgboss, archive TO app_migrator;
GRANT ALL ON ALL SEQUENCES IN SCHEMA app, pgboss, archive TO app_migrator;
GRANT ALL ON ALL FUNCTIONS IN SCHEMA app, pgboss, archive TO app_migrator;

-- Schema usage for runtime roles
GRANT USAGE ON SCHEMA app TO app_api, app_worker, app_readonly;
GRANT USAGE ON SCHEMA pgboss TO app_worker;

-- Default full read/write on mutable business tables in app for app_api and app_worker
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA app TO app_api, app_worker;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA app TO app_api, app_worker;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA app TO app_api, app_worker;

-- Read-only on global reference tables & views
REVOKE INSERT, UPDATE, DELETE ON app.permissions, app.report_definitions, app.job_status, app.live_scan_sessions FROM app_api, app_worker;
GRANT SELECT ON app.permissions, app.report_definitions, app.job_status, app.live_scan_sessions TO app_api, app_worker;

-- Append-only tables: REVOKE UPDATE and DELETE from ALL runtime roles (INSERT + SELECT only)
REVOKE UPDATE, DELETE ON
  app.asset_history,
  app.scan_reads,
  app.watchlist_hits,
  app.movements,
  app.login_attempts,
  app.device_telemetry,
  app.webhook_deliveries,
  app.settings_history,
  app.activity_log,
  app.activity_log_checks
FROM app_api, app_worker;

-- Worker access to pgboss queue
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA pgboss TO app_worker;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA pgboss TO app_worker;

-- Read-only role: SELECT only on app
GRANT SELECT ON ALL TABLES IN SCHEMA app TO app_readonly;
GRANT EXECUTE ON FUNCTION app.current_company_id(), app.current_scope_all(), app.current_scope_paths() TO app_readonly;

-- Re-verify Supabase client roles have zero privileges on app/pgboss/archive
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON ALL TABLES IN SCHEMA app FROM anon;
    REVOKE ALL ON SCHEMA app, pgboss, archive FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON ALL TABLES IN SCHEMA app FROM authenticated;
    REVOKE ALL ON SCHEMA app, pgboss, archive FROM authenticated;
  END IF;
END
$$;
