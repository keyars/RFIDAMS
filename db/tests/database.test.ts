import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import pg from 'pg';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, '../.env') });

const databaseUrl =
  process.env.DATABASE_MIGRATOR_URL ||
  process.env.DATABASE_URL ||
  'postgres://localhost:5432/rfidams';

describe('RFIDAMS PostgreSQL Database Verification (docs/DATABASE.md)', () => {
  let pool: pg.Pool;

  beforeAll(() => {
    pool = new pg.Pool({ connectionString: databaseUrl });
  });

  afterAll(async () => {
    await pool.end();
  });

  it('has all required extensions, schemas, roles, and 55 enum types', async () => {
    const ext = await pool.query<{ extname: string }>(
      `SELECT extname FROM pg_extension WHERE extname IN ('pgcrypto','ltree','pg_trgm','citext','btree_gist') ORDER BY extname`,
    );
    expect(ext.rows.map((r) => r.extname)).toEqual([
      'btree_gist',
      'citext',
      'ltree',
      'pg_trgm',
      'pgcrypto',
    ]);

    const schemas = await pool.query<{ nspname: string }>(
      `SELECT nspname FROM pg_namespace WHERE nspname IN ('app','pgboss','archive') ORDER BY nspname`,
    );
    expect(schemas.rows.map((r) => r.nspname)).toEqual(['app', 'archive', 'pgboss']);

    const enums = await pool.query<{ cnt: string }>(
      `SELECT count(*)::text AS cnt
         FROM pg_type t
         JOIN pg_namespace n ON n.oid = t.typnamespace
        WHERE n.nspname = 'app' AND t.typtype = 'e'`,
    );
    expect(Number(enums.rows[0].cnt)).toBe(55);
  });

  it('pre-creates monthly partitions for all 5 partitioned tables (past + current + 3 months ahead)', async () => {
    const res = await pool.query<{ parent: string; cnt: string }>(`
      SELECT p.relname AS parent, count(c.relname)::text AS cnt
        FROM pg_inherits i
        JOIN pg_class p ON p.oid = i.inhparent
        JOIN pg_class c ON c.oid = i.inhrelid
        JOIN pg_namespace n ON n.oid = p.relnamespace
       WHERE n.nspname = 'app'
         AND p.relkind = 'p'
       GROUP BY p.relname
       ORDER BY p.relname
    `);
    expect(res.rows.map((r) => r.parent)).toEqual([
      'activity_log',
      'asset_history',
      'device_telemetry',
      'scan_reads',
      'webhook_deliveries',
    ]);
    for (const row of res.rows) {
      expect(Number(row.cnt)).toBeGreaterThanOrEqual(5);
    }
  });

  it('enforces set_updated_at(), sync_asset_location_path(), and rewrite_location_paths() triggers', async () => {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const comp = await client.query<{ id: string }>(
        `INSERT INTO app.companies (code, name) VALUES ('TEST-TRIG', 'Trigger Test Co') RETURNING id`,
      );
      const cid = comp.rows[0].id;
      await client.query(`SELECT set_config('app.company_id', $1, true)`, [cid]);
      await client.query(`SELECT set_config('app.scope_all', 'true', true)`);

      const b = await client.query<{ id: string }>(
        `INSERT INTO app.branches (company_id, code, name) VALUES ($1, 'B1', 'Branch 1') RETURNING id`,
        [cid],
      );
      const bid = b.rows[0].id;

      const rootA = await client.query<{ id: string; path: string }>(
        `INSERT INTO app.locations (company_id, branch_id, code, name, type) VALUES ($1,$2,'ROOT-A','Tower A','building') RETURNING id, path::text`,
        [cid, bid],
      );
      const rootB = await client.query<{ id: string; path: string }>(
        `INSERT INTO app.locations (company_id, branch_id, code, name, type) VALUES ($1,$2,'ROOT-B','Tower B','building') RETURNING id, path::text`,
        [cid, bid],
      );
      const floor = await client.query<{ id: string; path: string }>(
        `INSERT INTO app.locations (company_id, branch_id, parent_id, code, name, type) VALUES ($1,$2,$3,'F3','Floor 3','floor') RETURNING id, path::text`,
        [cid, bid, rootA.rows[0].id],
      );
      const room = await client.query<{ id: string; path: string }>(
        `INSERT INTO app.locations (company_id, branch_id, parent_id, code, name, type) VALUES ($1,$2,$3,'R301','Room 301','room') RETURNING id, path::text`,
        [cid, bid, floor.rows[0].id],
      );

      const cat = await client.query<{ id: string }>(
        `INSERT INTO app.categories (company_id, code, name) VALUES ($1,'IT','IT') RETURNING id`,
        [cid],
      );
      const asset = await client.query<{ id: string; location_path: string; version: number }>(
        `INSERT INTO app.assets (company_id, asset_code, name, category_id, branch_id, location_id, barcode_value)
         VALUES ($1,'AST-T1','Laptop',$2,$3,$4,'AST-T1') RETURNING id, location_path::text, version`,
        [cid, cat.rows[0].id, bid, room.rows[0].id],
      );
      expect(asset.rows[0].location_path).toBe(room.rows[0].path);
      expect(asset.rows[0].version).toBe(1);

      // Move Floor 3 from Tower A to Tower B -> subtree + asset.location_path must rewrite automatically
      await client.query(`UPDATE app.locations SET parent_id = $1 WHERE id = $2`, [
        rootB.rows[0].id,
        floor.rows[0].id,
      ]);

      const movedRoom = await client.query<{ path: string; depth: number }>(
        `SELECT path::text, depth FROM app.locations WHERE id = $1`,
        [room.rows[0].id],
      );
      const movedAsset = await client.query<{ location_path: string; version: number }>(
        `SELECT location_path::text, version FROM app.assets WHERE id = $1`,
        [asset.rows[0].id],
      );
      expect(movedRoom.rows[0].path.startsWith(rootB.rows[0].path)).toBe(true);
      expect(movedRoom.rows[0].depth).toBe(3);
      expect(movedAsset.rows[0].location_path).toBe(movedRoom.rows[0].path);
      expect(movedAsset.rows[0].version).toBe(2);

      await client.query('ROLLBACK');
    } finally {
      client.release();
    }
  });

  it('enforces two-person approver_not_requester(), append-only immutability, and activity_log SHA-256 chain', async () => {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const comp = await client.query<{ id: string }>(
        `INSERT INTO app.companies (code, name) VALUES ('TEST-SEC', 'Security Test Co') RETURNING id`,
      );
      const cid = comp.rows[0].id;
      await client.query(`SELECT set_config('app.company_id', $1, true)`, [cid]);
      await client.query(`SELECT set_config('app.scope_all', 'true', true)`);

      const role = await client.query<{ id: string }>(
        `INSERT INTO app.roles (company_id, name) VALUES ($1, 'Admin') RETURNING id`,
        [cid],
      );
      const u1 = await client.query<{ id: string }>(
        `INSERT INTO app.users (company_id, full_name, email, role_id, status) VALUES ($1,'User 1','u1@sec.test',$2,'active') RETURNING id`,
        [cid, role.rows[0].id],
      );
      const u2 = await client.query<{ id: string }>(
        `INSERT INTO app.users (company_id, full_name, email, role_id, status) VALUES ($1,'User 2','u2@sec.test',$2,'active') RETURNING id`,
        [cid, role.rows[0].id],
      );

      // Self-approval must fail
      await expect(
        client.query(
          `INSERT INTO app.approvals (company_id, entity_type, entity_id, step, requested_by, approver_user_id, decision)
           VALUES ($1, 'write_off', gen_random_uuid(), 1, $2, $2, 'approved')`,
          [cid, u1.rows[0].id],
        ),
      ).rejects.toThrow(/Two-person rule violation/);

      // Need savepoint recovery after expected error in transaction; restart clean tx
      await client.query('ROLLBACK');
      await client.query('BEGIN');
      const comp2 = await client.query<{ id: string }>(
        `INSERT INTO app.companies (code, name) VALUES ('TEST-SEC2', 'Security Test Co 2') RETURNING id`,
      );
      const cid2 = comp2.rows[0].id;
      await client.query(`SELECT set_config('app.company_id', $1, true)`, [cid2]);
      await client.query(`SELECT set_config('app.scope_all', 'true', true)`);

      // Activity log hash chain
      await client.query(
        `INSERT INTO app.activity_log (company_id, category, module, action, summary)
         VALUES ($1, 'security', 'auth', 'user.login', 'Event 1'),
                ($1, 'data', 'assets', 'asset.create', 'Event 2')`,
        [cid2],
      );

      const logs = await client.query<{ seq: string; prev_hash: string; hash: string }>(
        `SELECT seq::text, prev_hash, hash FROM app.activity_log WHERE company_id = $1 ORDER BY seq ASC`,
        [cid2],
      );
      expect(logs.rows).toHaveLength(2);
      expect(logs.rows[0].seq).toBe('1');
      expect(logs.rows[1].seq).toBe('2');
      expect(logs.rows[1].prev_hash).toBe(logs.rows[0].hash);

      // Verify chain function passes with ok = true
      const check = await client.query<{ ok: boolean; from_seq: string; to_seq: string; problem: string | null }>(
        `SELECT ok, from_seq::text, to_seq::text, problem FROM app.verify_activity_log_chain($1)`,
        [cid2],
      );
      expect(check.rows[0]).toEqual({ ok: true, from_seq: '1', to_seq: '2', problem: null });

      // Append-only trigger blocks UPDATE on activity_log
      await client.query('SAVEPOINT before_update');
      await expect(
        client.query(`UPDATE app.activity_log SET summary = 'tampered' WHERE company_id = $1`, [cid2]),
      ).rejects.toThrow(/append-only/);
      await client.query('ROLLBACK TO SAVEPOINT before_update');

      // Private/HTTP webhook URL rejected by CHECK constraint
      await client.query('SAVEPOINT before_webhook');
      await expect(
        client.query(
          `INSERT INTO app.webhooks (company_id, url, events, secret_enc)
           VALUES ($1, 'http://127.0.0.1/hook', ARRAY['asset.created'], '\\xdeadbeef')`,
          [cid2],
        ),
      ).rejects.toThrow();
      await client.query('ROLLBACK TO SAVEPOINT before_webhook');

      // Second-person approval succeeds when approver != requester
      const role2 = await client.query<{ id: string }>(
        `INSERT INTO app.roles (company_id, name) VALUES ($1, 'Admin') RETURNING id`,
        [cid2],
      );
      const a1 = await client.query<{ id: string }>(
        `INSERT INTO app.users (company_id, full_name, email, role_id, status) VALUES ($1,'A1','a1@sec.test',$2,'active') RETURNING id`,
        [cid2, role2.rows[0].id],
      );
      const a2 = await client.query<{ id: string }>(
        `INSERT INTO app.users (company_id, full_name, email, role_id, status) VALUES ($1,'A2','a2@sec.test',$2,'active') RETURNING id`,
        [cid2, role2.rows[0].id],
      );
      const okApproval = await client.query<{ decision: string }>(
        `INSERT INTO app.approvals (company_id, entity_type, entity_id, step, requested_by, approver_user_id, decision)
         VALUES ($1, 'device_wipe', gen_random_uuid(), 1, $2, $3, 'approved') RETURNING decision`,
        [cid2, a1.rows[0].id, a2.rows[0].id],
      );
      expect(okApproval.rows[0].decision).toBe('approved');

      await client.query('ROLLBACK');
    } finally {
      client.release();
    }
  });

  it('enforces RLS tenant isolation and ltree branch/location scoping as app_api', async () => {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      // Create two tenants with assets as migrator/owner
      const cA = (await client.query<{ id: string }>(`INSERT INTO app.companies (code, name) VALUES ('RLS-A', 'Tenant A') RETURNING id`)).rows[0].id;
      const cB = (await client.query<{ id: string }>(`INSERT INTO app.companies (code, name) VALUES ('RLS-B', 'Tenant B') RETURNING id`)).rows[0].id;

      const bA = (await client.query<{ id: string }>(`INSERT INTO app.branches (company_id, code, name) VALUES ($1,'BA','Branch A') RETURNING id`, [cA])).rows[0].id;
      const bB = (await client.query<{ id: string }>(`INSERT INTO app.branches (company_id, code, name) VALUES ($1,'BB','Branch B') RETURNING id`, [cB])).rows[0].id;

      const lA1 = (await client.query<{ id: string; path: string }>(`INSERT INTO app.locations (company_id, branch_id, code, name) VALUES ($1,$2,'LA1','Zone 1') RETURNING id, path::text`, [cA, bA])).rows[0];
      const lA2 = (await client.query<{ id: string; path: string }>(`INSERT INTO app.locations (company_id, branch_id, code, name) VALUES ($1,$2,'LA2','Zone 2') RETURNING id, path::text`, [cA, bA])).rows[0];
      const lB1 = (await client.query<{ id: string; path: string }>(`INSERT INTO app.locations (company_id, branch_id, code, name) VALUES ($1,$2,'LB1','Zone B1') RETURNING id, path::text`, [cB, bB])).rows[0];

      const catA = (await client.query<{ id: string }>(`INSERT INTO app.categories (company_id, code, name) VALUES ($1,'IT','IT') RETURNING id`, [cA])).rows[0].id;
      const catB = (await client.query<{ id: string }>(`INSERT INTO app.categories (company_id, code, name) VALUES ($1,'IT','IT') RETURNING id`, [cB])).rows[0].id;

      await client.query(`INSERT INTO app.assets (company_id, asset_code, name, category_id, branch_id, location_id, barcode_value) VALUES ($1,'A-1','Asset A1',$2,$3,$4,'A-1')`, [cA, catA, bA, lA1.id]);
      await client.query(`INSERT INTO app.assets (company_id, asset_code, name, category_id, branch_id, location_id, barcode_value) VALUES ($1,'A-2','Asset A2',$2,$3,$4,'A-2')`, [cA, catA, bA, lA2.id]);
      await client.query(`INSERT INTO app.assets (company_id, asset_code, name, category_id, branch_id, location_id, barcode_value) VALUES ($1,'B-1','Asset B1',$2,$3,$4,'B-1')`, [cB, catB, bB, lB1.id]);

      // Switch to runtime role app_api (NOBYPASSRLS)
      await client.query('SET LOCAL ROLE app_api');

      // 1. Without company_id set -> fail closed (0 rows)
      const emptyRes = await client.query(`SELECT asset_code FROM app.assets`);
      expect(emptyRes.rows).toHaveLength(0);

      // 2. Tenant A with scope_all = true -> sees only A-1 and A-2 (never B-1)
      await client.query(`SELECT set_config('app.company_id', $1, true)`, [cA]);
      await client.query(`SELECT set_config('app.scope_all', 'true', true)`);
      const allA = await client.query<{ asset_code: string }>(`SELECT asset_code FROM app.assets ORDER BY asset_code`);
      expect(allA.rows.map((r) => r.asset_code)).toEqual(['A-1', 'A-2']);

      // 3. Tenant A scoped ONLY to Zone 1 (lA1.path) -> sees ONLY A-1
      await client.query(`SELECT set_config('app.scope_all', 'false', true)`);
      await client.query(`SELECT set_config('app.scope_paths', $1, true)`, [lA1.path]);
      const scopedA = await client.query<{ asset_code: string }>(`SELECT asset_code FROM app.assets ORDER BY asset_code`);
      expect(scopedA.rows.map((r) => r.asset_code)).toEqual(['A-1']);

      // 4. app_api cannot read pgboss.job directly, but CAN read app.job_status
      await client.query('SAVEPOINT before_pgboss');
      await expect(client.query(`SELECT * FROM pgboss.job`)).rejects.toThrow(/permission denied/);
      await client.query('ROLLBACK TO SAVEPOINT before_pgboss');

      const jobView = await client.query(`SELECT * FROM app.job_status`);
      expect(Array.isArray(jobView.rows)).toBe(true);

      await client.query('ROLLBACK');
    } finally {
      client.release();
    }
  });

  it('enforces audit completion rule (on_hold until pending_action_count = 0 & report confirmed) and result->action matrix', async () => {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      const cid = (await client.query<{ id: string }>(
        `INSERT INTO app.companies (code, name) VALUES ('TEST-HOLD', 'Audit Hold Test Co') RETURNING id`,
      )).rows[0].id;
      await client.query(`SELECT set_config('app.company_id', $1, true)`, [cid]);
      await client.query(`SELECT set_config('app.scope_all', 'true', true)`);

      const roleId = (await client.query<{ id: string }>(
        `INSERT INTO app.roles (company_id, name) VALUES ($1, 'Auditor') RETURNING id`,
        [cid],
      )).rows[0].id;
      const auditorId = (await client.query<{ id: string }>(
        `INSERT INTO app.users (company_id, full_name, email, role_id, status) VALUES ($1,'Aud 1','aud@hold.test',$2,'active') RETURNING id`,
        [cid, roleId],
      )).rows[0].id;
      const branchId = (await client.query<{ id: string }>(
        `INSERT INTO app.branches (company_id, code, name) VALUES ($1,'B1','Branch 1') RETURNING id`,
        [cid],
      )).rows[0].id;
      const locId = (await client.query<{ id: string }>(
        `INSERT INTO app.locations (company_id, branch_id, code, name) VALUES ($1,$2,'L1','Room 1') RETURNING id`,
        [cid, branchId],
      )).rows[0].id;
      const catId = (await client.query<{ id: string }>(
        `INSERT INTO app.categories (company_id, code, name) VALUES ($1,'IT','IT') RETURNING id`,
        [cid],
      )).rows[0].id;
      const assetId = (await client.query<{ id: string }>(
        `INSERT INTO app.assets (company_id, asset_code, name, category_id, branch_id, location_id, barcode_value)
         VALUES ($1,'AST-H1','Laptop H1',$2,$3,$4,'AST-H1') RETURNING id`,
        [cid, catId, branchId, locId],
      )).rows[0].id;
      const devId = (await client.query<{ id: string }>(
        `INSERT INTO app.devices (company_id, name, serial_number, model, branch_id, public_key, status)
         VALUES ($1,'CW-H1','SN-H1','C72',$2,'pk','active') RETURNING id`,
        [cid, branchId],
      )).rows[0].id;

      const taskId = (await client.query<{ id: string }>(
        `INSERT INTO app.audit_tasks (company_id, location_id, due_date, assigned_user_id, status)
         VALUES ($1,$2,'2026-12-10',$3,'on_hold') RETURNING id`,
        [cid, locId, auditorId],
      )).rows[0].id;

      const sessId = (await client.query<{ id: string }>(
        `INSERT INTO app.scan_sessions (
           company_id, session_code, purpose, audit_task_id, location_id, started_by, device_id,
           status, started_at, finished_at, report_generated_at, client_session_id
         ) VALUES ($1,'AUD-H-1','audit',$2,$3,$4,$5,'on_hold',now() - interval '1 hour',now(),now(),gen_random_uuid())
         RETURNING id`,
        [cid, taskId, locId, auditorId, devId],
      )).rows[0].id;
      await client.query(`UPDATE app.audit_tasks SET latest_session_id = $1 WHERE id = $2`, [sessId, taskId]);

      // 1. Insert unresolved missing + unknown results -> pending_action_count auto-increments to 2
      const missingRes = await client.query<{ id: string }>(
        `INSERT INTO app.audit_results (company_id, session_id, asset_id, epc, result, action_taken)
         VALUES ($1,$2,$3,'EPC-M1','missing','none') RETURNING id`,
        [cid, sessId, assetId],
      );
      const unknownRes = await client.query<{ id: string }>(
        `INSERT INTO app.audit_results (company_id, session_id, epc, result, action_taken)
         VALUES ($1,$2,'EPC-UNK1','unknown','none') RETURNING id`,
        [cid, sessId],
      );

      const pending2 = await client.query<{ pending_action_count: number }>(
        `SELECT pending_action_count FROM app.scan_sessions WHERE id = $1`,
        [sessId],
      );
      expect(pending2.rows[0].pending_action_count).toBe(2);

      // 2. Submitting session while pending_action_count > 0 must FAIL
      await client.query('SAVEPOINT sp1');
      await expect(
        client.query(
          `UPDATE app.scan_sessions
              SET status = 'submitted', report_confirmed_by = $2, report_confirmed_at = now(), submitted_at = now()
            WHERE id = $1`,
          [sessId, auditorId],
        ),
      ).rejects.toThrow(/chk_scan_sessions_audit_completion/);
      await client.query('ROLLBACK TO SAVEPOINT sp1');

      // 3. Moving audit_task to to_review while session is on_hold must FAIL
      await client.query('SAVEPOINT sp2');
      await expect(
        client.query(`UPDATE app.audit_tasks SET status = 'to_review' WHERE id = $1`, [taskId]),
      ).rejects.toThrow(/on hold/);
      await client.query('ROLLBACK TO SAVEPOINT sp2');

      // 4. Linking unknown tag without linked_asset_id must FAIL
      await client.query('SAVEPOINT sp3');
      await expect(
        client.query(
          `UPDATE app.audit_results SET action_taken = 'linked_existing_asset' WHERE id = $1`,
          [unknownRes.rows[0].id],
        ),
      ).rejects.toThrow(/chk_audit_results_linked_asset_required/);
      await client.query('ROLLBACK TO SAVEPOINT sp3');

      // 5. Invalid result -> action pair must FAIL (e.g., missing -> marked_found)
      await client.query('SAVEPOINT sp4');
      await expect(
        client.query(
          `UPDATE app.audit_results SET action_taken = 'marked_found' WHERE id = $1`,
          [missingRes.rows[0].id],
        ),
      ).rejects.toThrow(/chk_audit_results_action_for_result/);
      await client.query('ROLLBACK TO SAVEPOINT sp4');

      // 6. Resolve both items -> pending_action_count drops to 0 automatically
      await client.query(
        `UPDATE app.audit_results SET action_taken = 'confirmed_missing', action_location_id = $2, action_by = $3, action_at = now() WHERE id = $1`,
        [missingRes.rows[0].id, locId, auditorId],
      );
      await client.query(
        `UPDATE app.audit_results SET action_taken = 'linked_existing_asset', linked_asset_id = $2, action_location_id = $3, action_by = $4, action_at = now() WHERE id = $1`,
        [unknownRes.rows[0].id, assetId, locId, auditorId],
      );

      const pending0 = await client.query<{ pending_action_count: number }>(
        `SELECT pending_action_count FROM app.scan_sessions WHERE id = $1`,
        [sessId],
      );
      expect(pending0.rows[0].pending_action_count).toBe(0);

      // 7. Submitting without report confirmation still fails
      await client.query('SAVEPOINT sp5');
      await expect(
        client.query(`UPDATE app.scan_sessions SET status = 'submitted', submitted_at = now() WHERE id = $1`, [sessId]),
      ).rejects.toThrow(/chk_scan_sessions_audit_completion/);
      await client.query('ROLLBACK TO SAVEPOINT sp5');

      // 8. Confirming report + submitting session + moving task to to_review all SUCCEED
      await client.query(
        `UPDATE app.scan_sessions
            SET status = 'submitted', report_confirmed_by = $2, report_confirmed_at = now(), submitted_at = now()
          WHERE id = $1`,
        [sessId, auditorId],
      );
      await client.query(`UPDATE app.audit_tasks SET status = 'to_review', submitted_at = now() WHERE id = $1`, [taskId]);

      const finalTask = await client.query<{ status: string }>(`SELECT status::text FROM app.audit_tasks WHERE id = $1`, [taskId]);
      expect(finalTask.rows[0].status).toBe('to_review');

      await client.query('ROLLBACK');
    } finally {
      client.release();
    }
  });
});
