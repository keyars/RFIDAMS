import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomBytes, randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { pool } from '../src/db.js';
import { generateTotpCode } from '../src/security/crypto.js';
import { DEV_ACCOUNTS, DEV_PASSWORD } from '../src/seed-dev-auth.js';
import { signHandheldCalls } from './handheld-helpers.js';
import { MIGRATIONS } from '../../mobile/src/data/db/schema';
import { AuditSession } from '../../mobile/src/scan/audit';
import { sqlLookup } from '../../mobile/src/scan/lookup';
import { uploadAudit, type Progress } from '../../mobile/src/scan/upload';

/**
 * The handheld's own count and the server's count of the same audit must agree.
 * The phone's engine runs here exactly as on the device (same code, same SQLite tables), fed from this database,
 * and the finished audit goes through the real routes.
 */
const jar = (res: { headers: Record<string, unknown> }) => {
  const raw = res.headers['set-cookie'];
  const arr = Array.isArray(raw) ? raw : typeof raw === 'string' ? [raw] : [];
  return arr.map((l) => String(l).split(';')[0]).filter((p) => !p.endsWith('=')).join('; ');
};
const newEpc = () => `E2${randomBytes(11).toString('hex').toUpperCase()}`;
type Raw = { prepare: (s: string) => { run: (...a: unknown[]) => void; all: (...a: unknown[]) => unknown[] }; exec: (s: string) => void };

describe('scan end to end: handheld count equals server count', () => {
  let app: FastifyInstance;
  let restore: () => Promise<void>;
  let cookie = '';
  let deviceId = '';
  let allowedBefore: unknown;
  let branchId = '';
  let loc: { id: string; path: string; name: string };
  let category = '';
  const sessions: string[] = [];
  const assets: string[] = [];
  const epcs: string[] = [];
  let lostEpc: string | null = null;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
    restore = signHandheldCalls(app);
    const a = DEV_ACCOUNTS[0];
    const r1 = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: a.email, password: DEV_PASSWORD } });
    const r2 = await app.inject({ method: 'POST', url: '/api/auth/mfa/verify', headers: { cookie: jar(r1) }, payload: { code: generateTotpCode(a.totpSecret!) } });
    cookie = jar(r2);
    deviceId = (await pool.query<{ id: string }>(`SELECT id FROM app.devices WHERE status = 'active' ORDER BY name LIMIT 1`)).rows[0].id;
    allowedBefore = (await pool.query(`SELECT settings_override FROM app.devices WHERE id = $1`, [deviceId])).rows[0].settings_override;
    await pool.query(`UPDATE app.devices SET settings_override = settings_override - 'allowedBranchIds' WHERE id = $1`, [deviceId]);
    branchId = (await call('GET', 'branches') as { branches: Array<{ id: string }> }).branches[0].id;
    loc = (
      await pool.query(
        `SELECT l.id, l.path::text AS path, l.name FROM app.locations l JOIN app.assets a ON a.location_path <@ l.path AND a.is_active
          JOIN app.asset_tags t ON t.asset_id = a.id AND t.state = 'active'
          WHERE l.branch_id = $1 AND l.is_active GROUP BY l.id HAVING count(*) >= 6 ORDER BY count(*) LIMIT 1`,
        [branchId],
      )
    ).rows[0];
    category = (await pool.query<{ id: string }>(`SELECT id FROM app.categories ORDER BY name LIMIT 1`)).rows[0].id;
  }, 90_000);

  afterAll(async () => {
    for (const id of sessions) {
      await pool.query(`UPDATE app.scan_sessions SET status = 'abandoned', report_confirmed_at = NULL WHERE id = $1 OR client_session_id = $1`, [id]).catch(() => {});
      // Reads are append-only on the server, so a test audit stays as an abandoned session
    }
    for (const id of assets) {
      await pool.query(`DELETE FROM app.asset_tags WHERE asset_id = $1`, [id]).catch(() => {});
      await pool.query(`DELETE FROM app.asset_history WHERE asset_id = $1`, [id]).catch(() => {});
      await pool.query(`DELETE FROM app.activity_log WHERE entity_id = $1`, [id]).catch(() => {});
      await pool.query(`DELETE FROM app.assets WHERE id = $1`, [id]).catch(() => {});
    }
    await pool.query(`DELETE FROM app.unknown_tags WHERE epc = ANY($1)`, [epcs]).catch(() => {});
    await pool.query(`UPDATE app.devices SET settings_override = $2 WHERE id = $1`, [deviceId, allowedBefore]);
    await restore();
    await app.close();
  });

  const call = async <T = unknown>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> => {
    const res = await app.inject({ method, url: `/api/handheld/${path}`, payload: body as object | undefined, headers: { cookie, 'x-device-id': deviceId } });
    if (res.statusCode >= 400) throw Object.assign(new Error(`${path}: ${res.statusCode} ${res.body}`), { status: res.statusCode });
    return res.json() as T;
  };

  /** What a handheld that downloaded this place holds. */
  async function phoneDb() {
    const raw = new DatabaseSync(':memory:') as unknown as Raw;
    const db = {
      run: async (sql: string, params: unknown[] = []) => { raw.prepare(sql).run(...params); },
      all: async (sql: string, params: unknown[] = []) => raw.prepare(sql).all(...params),
      transaction: async (fn: (d: unknown) => unknown) => { raw.exec('BEGIN'); try { const o = await fn(db); raw.exec('COMMIT'); return o; } catch (e) { raw.exec('ROLLBACK'); throw e; } },
    } as never as import('../../mobile/src/data/db/types').Db;
    for (const m of MIGRATIONS) for (const s of m) raw.exec(s);
    for (const l of (await pool.query(`SELECT id, path::text AS path, name, location_tag_epc FROM app.locations WHERE branch_id = $1`, [branchId])).rows)
      await db.run('INSERT INTO locations (id, path, name, data) VALUES (?,?,?,?)', [l.id, l.path, l.name, JSON.stringify({ location_tag_epc: l.location_tag_epc })]);
    // everything the phone would have downloaded: the place and below, plus the assets used as "from elsewhere"
    for (const a of (await pool.query(`SELECT id, asset_code, name, location_id, location_path::text AS location_path, status::text AS status, current_epc FROM app.assets WHERE branch_id = $1 AND is_active`, [branchId])).rows)
      await db.run('INSERT INTO assets (id, asset_code, name, location_id, location_path, status, current_epc, data) VALUES (?,?,?,?,?,?,?,?)', [a.id, a.asset_code, a.name, a.location_id, a.location_path, a.status, a.current_epc, '{}']);
    for (const t of (await pool.query(`SELECT id, asset_id, epc FROM app.asset_tags WHERE state = 'active'`)).rows) await db.run("INSERT OR REPLACE INTO asset_tags (id, asset_id, epc, state, data) VALUES (?,?,?,'active','{}')", [t.id, t.asset_id, t.epc]);
    for (const m of (await pool.query(`SELECT id, asset_id, status FROM app.missing_cases WHERE status IN ('missing','watching','write_off_requested')`)).rows) await db.run("INSERT INTO missing_cases (id, asset_id, status, data) VALUES (?,?,?,'{}')", [m.id, m.asset_id, m.status]);
    return db;
  }

  it('gives the same Found, Missing, Misplaced, Unknown and percentage as the server, and submits', async () => {
    const db = await phoneDb();
    const id = randomUUID();
    sessions.push(id);
    const s = await AuditSession.start(db, { id, locationId: loc.id, locationPath: loc.path, locationName: loc.name, now: Date.now() - 600_000 });
    const lk = await sqlLookup(db);

    const inside = (await pool.query<{ epc: string; id: string }>(
      `SELECT upper(t.epc) AS epc, a.id FROM app.assets a JOIN app.asset_tags t ON t.asset_id = a.id AND t.state = 'active'
        WHERE a.is_active AND a.status NOT IN ('disposed','reverted','in_transit') AND a.location_path <@ $1::ltree AND a.status <> 'missing'
          AND NOT EXISTS (SELECT 1 FROM app.missing_cases m WHERE m.asset_id = a.id AND m.status IN ('missing','watching','write_off_requested'))
        ORDER BY a.asset_code`, [loc.path])).rows;
    const outside = (await pool.query<{ epc: string }>(
      `SELECT upper(t.epc) AS epc FROM app.assets a JOIN app.asset_tags t ON t.asset_id = a.id AND t.state = 'active'
        WHERE a.branch_id = $1 AND a.is_active AND NOT (a.location_path <@ $2::ltree) AND a.status <> 'missing'
          AND NOT EXISTS (SELECT 1 FROM app.missing_cases m WHERE m.asset_id = a.id AND m.status IN ('missing','watching','write_off_requested')) LIMIT 2`, [branchId, loc.path])).rows;
    const lost = (await pool.query<{ epc: string }>(
      `SELECT upper(t.epc) AS epc FROM app.assets a JOIN app.asset_tags t ON t.asset_id = a.id AND t.state = 'active'
        WHERE a.is_active AND a.location_path <@ $1::ltree AND (a.status = 'missing' OR EXISTS (SELECT 1 FROM app.missing_cases m WHERE m.asset_id = a.id AND m.status IN ('missing','watching','write_off_requested'))) LIMIT 1`, [loc.path])).rows;
    lostEpc = lost[0]?.epc ?? null;
    const stranger = newEpc();
    epcs.push(stranger);
    const half = inside.slice(0, Math.ceil(inside.length / 2));
    const reads = [...half.map((r) => ({ epc: r.epc, rssi: -55 })), ...outside.map((r) => ({ epc: r.epc, rssi: -62 })), ...lost.map((r) => ({ epc: r.epc, rssi: -70 })), { epc: stranger, rssi: -75 }];
    // delivered in uneven batches, with repeats, like a reader would
    for (let i = 0; i < reads.length; i += 7) await s.ingest(reads.slice(i, i + 9), lk, Date.now() - 500_000 + i);
    await s.ingest(reads.slice(0, 5), lk, Date.now() - 400_000);
    await s.finish(Date.now() - 300_000);
    const local = s.counts();
    expect(local.found).toBe(half.length);
    expect(local.misplaced).toBe(outside.length);
    expect(local.unknown).toBe(1);

    // decisions of every kind
    await s.decideAll('missing', 'confirmed_missing');
    for (const m of s.list('misplaced')) await s.decide(m.key, 'flagged_to_return');
    for (const m of s.list('found_from_lost')) await s.decide(m.key, 'marked_found');
    const created = await s.decide(stranger, 'created_new_asset', { newAsset: { name: 'Found by scan test', categoryId: category, locationId: loc.id } });
    expect(created).toBeNull();
    await s.setNote('end to end');
    expect(s.counts().pending).toBe(0);

    let saved: Progress = {};
    // the connection drops after the reads on the first try
    let calls = 0;
    const flaky = async <T,>(m: 'GET' | 'POST', p: string, b?: unknown) => { if (++calls === 3) throw Object.assign(new Error('network'), { status: 0 }); return call<T>(m, p, b); };
    await expect(uploadAudit(flaky, s, saved, async (p) => { saved = JSON.parse(JSON.stringify(p)); }, randomUUID)).rejects.toThrow('network');
    expect(saved.serverId).toBeTruthy();
    const server = await uploadAudit(call, s, saved, async (p) => { saved = JSON.parse(JSON.stringify(p)); }, randomUUID);
    const again = await uploadAudit(call, s, saved, async (p) => { saved = JSON.parse(JSON.stringify(p)); }, randomUUID);
    expect(again).toEqual(server);

    expect({ expected: server.expected, found: server.found, missing: server.missing, misplaced: server.misplaced, unknown: server.unknown, foundFromLost: server.foundFromLost, foundPct: server.foundPct })
      .toEqual({ expected: local.expected, found: local.found, missing: local.missing, misplaced: local.misplaced, unknown: local.unknown, foundFromLost: local.foundFromLost, foundPct: local.pct });
    expect(server.status).toBe('submitted');
    expect(server.pendingDecisions).toBe(0);

    const row = (await pool.query(`SELECT id, duration_seconds, counter_note FROM app.scan_sessions WHERE client_session_id = $1`, [id])).rows[0];
    expect(row.counter_note).toBe('end to end');
    expect(row.duration_seconds).toBeGreaterThan(0);
    const serverSession = saved.serverId!;
    // server sessions are cleaned up by the real id
    sessions.push(serverSession);
    const made = (await pool.query<{ linked_asset_id: string }>(`SELECT linked_asset_id FROM app.audit_results WHERE session_id = $1 AND epc = $2`, [serverSession, stranger])).rows[0];
    expect(made.linked_asset_id).toBeTruthy();
    assets.push(made.linked_asset_id);
    const bound = (await pool.query(`SELECT 1 FROM app.asset_tags WHERE asset_id = $1 AND upper(epc) = $2 AND state = 'active'`, [made.linked_asset_id, stranger])).rowCount;
    expect(bound).toBe(1);
    expect((await pool.query(`SELECT count(*)::int AS n FROM app.assets WHERE client_ref IS NOT NULL AND name = 'Found by scan test' AND id = $1`, [made.linked_asset_id])).rows[0].n).toBe(1);
  }, 120_000);
});
