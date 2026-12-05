/**
 * DEVELOPMENT ONLY: past service visits and past recoveries, so the Service cost and
 * Recovered assets reports have something to show. History only: no asset changes state.
 * Idempotent, and every row is marked "Sample history" so it can be found and removed.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import pg from 'pg';

const MARK = 'Sample history';

async function main() {
  dotenv.config({ path: path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '.env') });
  if (process.env.NODE_ENV === 'production') throw new Error('Refusing to add sample data in production.');
  const client = new pg.Client({ connectionString: process.env.DATABASE_MIGRATOR_URL || process.env.DATABASE_URL || 'postgres://localhost:5432/rfidams' });
  await client.connect();
  try {
    const companies = (await client.query<{ id: string }>(`SELECT id FROM app.companies WHERE code = 'ACME-UAE'`)).rows;
    if (companies.length === 0) throw new Error('Run seed:synthetic first.');
    const companyId = companies[0].id;
    await client.query('BEGIN');
    await client.query(`SELECT set_config('app.company_id', $1, true), set_config('app.scope_all', 'true', true)`, [companyId]);

    const visits = await client.query(
      `INSERT INTO app.maintenance_logs (company_id, asset_id, kind, performed_on, vendor_id, cost, currency, what_was_done, state)
       SELECT $1, a.id, k.kind, current_date - (a.n * 3 % 360)::int, v.id, 150 + (a.n * 37 % 1850), c.base_currency,
              $2 || ': routine service', 'done'
         FROM (SELECT id, row_number() OVER (ORDER BY asset_code) AS n FROM app.assets WHERE company_id = $1 AND is_active AND status <> 'disposed' ORDER BY asset_code LIMIT 240) a
         JOIN app.companies c ON c.id = $1
         JOIN LATERAL (SELECT DISTINCT kind FROM app.maintenance_logs WHERE company_id = $1 ORDER BY kind LIMIT 1) k ON true
         LEFT JOIN LATERAL (SELECT id FROM app.vendors WHERE company_id = $1 ORDER BY name OFFSET (a.n % 3) LIMIT 1) v ON true
        WHERE NOT EXISTS (SELECT 1 FROM app.maintenance_logs m WHERE m.company_id = $1 AND m.what_was_done LIKE $2 || '%')`,
      [companyId, MARK],
    );

    const recoveries = await client.query(
      `INSERT INTO app.missing_cases (company_id, asset_id, missing_since, book_value, status, recovered_at, recovered_location_id, recovered_method, recovery_note)
       SELECT $1, a.id, now() - make_interval(days => (a.n * 5 % 300)::int + 3 + (a.n % 40)::int), a.book_value, 'recovered',
              now() - make_interval(days => (a.n * 5 % 300)::int + 3), a.location_id,
              (enum_range(NULL::app.recovery_method))[1 + a.n % cardinality(enum_range(NULL::app.recovery_method))], $2
         FROM (SELECT id, book_value, location_id, row_number() OVER (ORDER BY asset_code DESC) AS n FROM app.assets
                WHERE company_id = $1 AND is_active AND status = 'in_use' ORDER BY asset_code DESC LIMIT 60) a
        WHERE NOT EXISTS (SELECT 1 FROM app.missing_cases m WHERE m.company_id = $1 AND m.recovery_note = $2)`,
      [companyId, MARK],
    );
    await client.query('COMMIT');
    console.log(`Added ${visits.rowCount} service visits and ${recoveries.rowCount} recoveries.`);
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    await client.end();
  }
}

main().catch((e) => {
  console.error((e as Error).message);
  process.exit(1);
});
