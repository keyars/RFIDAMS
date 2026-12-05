/**
 * Reconciliation: every asset status must agree with its Operations records.
 * Exits non-zero if anything disagrees.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import pg from 'pg';

export const OPERATION_CHECKS: Array<{ name: string; sql: string }> = [
  {
    name: 'Asset says checked out but has no open check-out',
    sql: `SELECT a.asset_code FROM app.assets a WHERE a.is_active AND a.status = 'checked_out'
            AND NOT EXISTS (SELECT 1 FROM app.checkouts c WHERE c.asset_id = a.id AND c.checked_in_at IS NULL AND c.status = 'checked_out')`,
  },
  {
    name: 'Open check-out but the asset does not say checked out',
    sql: `SELECT a.asset_code FROM app.checkouts c JOIN app.assets a ON a.id = c.asset_id
           WHERE c.checked_in_at IS NULL AND c.status = 'checked_out' AND a.status NOT IN ('checked_out', 'missing')`,
  },
  {
    name: 'Asset under maintenance without an open visit',
    sql: `SELECT a.asset_code FROM app.assets a WHERE a.is_active AND a.status = 'under_repair'
            AND NOT EXISTS (SELECT 1 FROM app.maintenance_logs m WHERE m.asset_id = a.id AND m.state = 'open')`,
  },
  {
    name: 'Open visit but the asset is not under maintenance',
    sql: `SELECT a.asset_code FROM app.maintenance_logs m JOIN app.assets a ON a.id = m.asset_id
           WHERE m.state = 'open' AND a.status NOT IN ('under_repair', 'missing')`,
  },
  {
    name: 'Asset in transit without a dispatched, open transfer line',
    sql: `SELECT a.asset_code FROM app.assets a WHERE a.is_active AND a.status = 'in_transit'
            AND NOT EXISTS (SELECT 1 FROM app.transfer_items i WHERE i.asset_id = a.id AND i.is_open AND i.dispatched)`,
  },
  {
    name: 'Dispatched, open transfer line but the asset is not in transit',
    sql: `SELECT a.asset_code FROM app.transfer_items i JOIN app.assets a ON a.id = i.asset_id
           WHERE i.is_open AND i.dispatched AND a.status NOT IN ('in_transit', 'missing')`,
  },
  {
    name: 'Transfer counts disagree with its lines',
    sql: `SELECT t.transfer_code FROM app.transfers t
           WHERE t.status <> 'cancelled' AND t.selection_mode = 'register'
             AND (t.item_count <> (SELECT count(*) FROM app.transfer_items i WHERE i.transfer_id = t.id)
               OR t.discrepancy_count <> (SELECT count(*) FROM app.transfer_items i WHERE i.transfer_id = t.id AND i.result IN ('missing', 'extra', 'damaged') AND i.resolution IS NULL))`,
  },
  {
    name: 'Open record without its lock',
    sql: `SELECT c.checkout_code FROM app.checkouts c WHERE c.checked_in_at IS NULL AND c.status = 'checked_out'
            AND NOT EXISTS (SELECT 1 FROM app.operation_locks l WHERE l.ref_id = c.id)
          UNION ALL SELECT m.id::text FROM app.maintenance_logs m WHERE m.state = 'open'
            AND NOT EXISTS (SELECT 1 FROM app.operation_locks l WHERE l.ref_id = m.id)
          UNION ALL SELECT i.id::text FROM app.transfer_items i WHERE i.is_open
            AND NOT EXISTS (SELECT 1 FROM app.operation_locks l WHERE l.ref_id = i.transfer_id AND l.asset_id = i.asset_id)`,
  },
  {
    name: 'Open disposal request without a lock on each asset',
    sql: `SELECT d.disposal_code FROM app.disposals d, unnest(d.asset_ids) x
           WHERE d.method <> 'write_off' AND d.status IN ('pending_approval', 'approved')
             AND NOT EXISTS (SELECT 1 FROM app.operation_locks l WHERE l.ref_id = d.id AND l.asset_id = x)`,
  },
  {
    name: 'Disposed request whose asset is not disposed or still has an active tag',
    sql: `SELECT d.disposal_code || ' ' || a.asset_code FROM app.disposals d JOIN app.assets a ON a.id = ANY(d.asset_ids)
           WHERE d.method <> 'write_off' AND d.status = 'completed'
             AND (a.status <> 'disposed' OR EXISTS (SELECT 1 FROM app.asset_tags g WHERE g.asset_id = a.id AND g.state = 'active'))`,
  },
  {
    name: 'Disposed asset still in an open operation',
    sql: `SELECT a.asset_code FROM app.operation_locks l JOIN app.assets a ON a.id = l.asset_id WHERE a.status = 'disposed'`,
  },
];

export async function runOperationChecks(client: pg.Client | pg.PoolClient) {
  const results: Array<{ name: string; count: number; sample: string[] }> = [];
  for (const c of OPERATION_CHECKS) {
    const rows = (await client.query<Record<string, string>>(c.sql)).rows;
    results.push({ name: c.name, count: rows.length, sample: rows.slice(0, 5).map((r) => Object.values(r)[0]) });
  }
  return results;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
  dotenv.config({ path: path.join(root, 'db', '.env') });
  const client = new pg.Client({ connectionString: process.env.DATABASE_MIGRATOR_URL || process.env.DATABASE_URL || 'postgres://localhost:5432/rfidams' });
  await client.connect();
  const results = await runOperationChecks(client);
  await client.end();
  for (const r of results) console.log(`${r.count === 0 ? 'ok  ' : 'FAIL'} ${r.name}${r.count ? `: ${r.count} (${r.sample.join(', ')})` : ''}`);
  const bad = results.filter((r) => r.count > 0).length;
  console.log(bad === 0 ? 'Operations data is consistent.' : `${bad} check(s) failed.`);
  process.exit(bad === 0 ? 0 : 1);
}
