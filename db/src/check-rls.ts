/**
 * CI Security & RLS Gate (docs/DATABASE.md §2, §20)
 * Fails with non-zero exit code if ANY table in schema `app` is missing:
 *  - ENABLE ROW LEVEL SECURITY
 *  - FORCE ROW LEVEL SECURITY
 *  - At least one RLS policy (for parent/base tables)
 *  - Restrictive scope policies on location-scoped tables
 *  - Append-only privilege restrictions on runtime roles
 *  - NOBYPASSRLS on runtime roles
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import pg from 'pg';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..', '..');
dotenv.config({ path: path.join(rootDir, 'db', '.env') });

const databaseUrl =
  process.env.DATABASE_MIGRATOR_URL ||
  process.env.DATABASE_URL ||
  'postgres://localhost:5432/rfidams';

const APPEND_ONLY_TABLES = [
  'asset_history',
  'scan_reads',
  'watchlist_hits',
  'movements',
  'login_attempts',
  'device_telemetry',
  'webhook_deliveries',
  'settings_history',
  'activity_log',
  'activity_log_checks',
];

const SCOPE_REQUIRED_TABLES = ['locations', 'assets', 'audit_tasks', 'scan_sessions'];

async function main() {
  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  const failures: string[] = [];

  try {
    // 1. Check every table in schema `app` (including partitions) has RLS enabled and forced
    const tablesRes = await client.query<{
      table_name: string;
      relkind: string;
      relispartition: boolean;
      relrowsecurity: boolean;
      relforcerowsecurity: boolean;
    }>(`
      SELECT
        c.relname AS table_name,
        c.relkind,
        c.relispartition,
        c.relrowsecurity,
        c.relforcerowsecurity
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'app'
        AND c.relkind IN ('r', 'p')
      ORDER BY c.relname
    `);

    if (tablesRes.rows.length === 0) {
      failures.push('No tables found in schema app. Have migrations been run?');
    }

    const parentTables = tablesRes.rows.filter((t) => !t.relispartition);

    for (const t of tablesRes.rows) {
      if (!t.relrowsecurity) {
        failures.push(`Table app.${t.table_name} does NOT have ROW LEVEL SECURITY enabled.`);
      }
      if (!t.relforcerowsecurity) {
        failures.push(`Table app.${t.table_name} does NOT have FORCE ROW LEVEL SECURITY enabled.`);
      }
    }

    // 2. Check every non-partition table in `app` has at least one RLS policy
    const policiesRes = await client.query<{
      tablename: string;
      policyname: string;
      permissive: string;
    }>(`
      SELECT tablename, policyname, permissive
      FROM pg_policies
      WHERE schemaname = 'app'
    `);

    const policiesByTable = new Map<string, Array<{ policyname: string; permissive: string }>>();
    for (const p of policiesRes.rows) {
      const list = policiesByTable.get(p.tablename) ?? [];
      list.push({ policyname: p.policyname, permissive: p.permissive });
      policiesByTable.set(p.tablename, list);
    }

    for (const t of parentTables) {
      const pols = policiesByTable.get(t.table_name) ?? [];
      if (pols.length === 0) {
        failures.push(`Table app.${t.table_name} has NO RLS policies defined.`);
      }
    }

    // 3. Check restrictive branch/location scope policies
    for (const tbl of SCOPE_REQUIRED_TABLES) {
      const pols = policiesByTable.get(tbl) ?? [];
      const hasRestrictive = pols.some((p) => p.permissive === 'RESTRICTIVE');
      if (!hasRestrictive) {
        failures.push(`Table app.${tbl} is missing a RESTRICTIVE location/branch scope policy.`);
      }
    }

    // 4. Check runtime roles cannot bypass RLS and are not superusers
    const rolesRes = await client.query<{
      rolname: string;
      rolsuper: boolean;
      rolbypassrls: boolean;
    }>(`
      SELECT rolname, rolsuper, rolbypassrls
      FROM pg_roles
      WHERE rolname IN ('app_api', 'app_worker', 'app_readonly')
      ORDER BY rolname
    `);

    if (rolesRes.rows.length !== 3) {
      failures.push(`Expected 3 runtime roles (app_api, app_worker, app_readonly), found ${rolesRes.rows.length}.`);
    }
    for (const r of rolesRes.rows) {
      if (r.rolsuper) failures.push(`Runtime role ${r.rolname} must NOT be a superuser.`);
      if (r.rolbypassrls) failures.push(`Runtime role ${r.rolname} must have NOBYPASSRLS.`);
    }

    // 5. Check append-only tables deny UPDATE/DELETE to runtime roles
    for (const tbl of APPEND_ONLY_TABLES) {
      for (const role of ['app_api', 'app_worker', 'app_readonly']) {
        const privRes = await client.query<{ can_update: boolean; can_delete: boolean }>(
          `SELECT has_table_privilege($1, $2, 'UPDATE') AS can_update,
                  has_table_privilege($1, $2, 'DELETE') AS can_delete`,
          [role, `app.${tbl}`],
        );
        if (privRes.rows[0]?.can_update) {
          failures.push(`Role ${role} must NOT have UPDATE privilege on append-only table app.${tbl}.`);
        }
        if (privRes.rows[0]?.can_delete) {
          failures.push(`Role ${role} must NOT have DELETE privilege on append-only table app.${tbl}.`);
        }
      }
    }

    // 6. Check app_api cannot access pgboss schema
    const pgbossPriv = await client.query<{ has_usage: boolean }>(
      `SELECT has_schema_privilege('app_api', 'pgboss', 'USAGE') AS has_usage`,
    );
    if (pgbossPriv.rows[0]?.has_usage) {
      failures.push('Role app_api must NOT have USAGE on schema pgboss.');
    }

    if (failures.length > 0) {
      console.error(`RLS/Security audit FAILED (${failures.length} issue(s)):`);
      for (const f of failures) {
        console.error(`  - ${f}`);
      }
      process.exit(1);
    }

    console.log(
      `RLS/Security audit PASSED: ${parentTables.length} base/partitioned tables + ${tablesRes.rows.length - parentTables.length} partitions verified (${policiesRes.rows.length} policies, 0 gaps).`,
    );
  } finally {
    await client.end();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
