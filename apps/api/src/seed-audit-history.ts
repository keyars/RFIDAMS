/**
 * Demo audit history seeder (NEVER runs in production).
 * Creates ~30 days of realistic audit sessions per branch through the same audit engine rules:
 * approved history, a few waiting for review, one on hold and two live sessions.
 * Missing items in history are reviewed as "accept" so existing asset statuses / missing cases are not changed.
 * Idempotent: does nothing if seeded history already exists.
 */
import { randomUUID } from 'node:crypto';
import { pool, withTenantContext } from './db.js';
import { addDays, applyApproval, nextNumber, recomputeSessionCounts } from './lib/audit-engine.js';

if (process.env.NODE_ENV === 'production') throw new Error('Refusing to seed demo audit history in production.');

const SEED_TAG = 'seed-audit-history';

async function main() {
  const company = (await pool.query<{ id: string }>(`SELECT id FROM app.companies WHERE code = 'ACME-UAE'`)).rows[0];
  if (!company) throw new Error('Company ACME-UAE not found.');
  const admin = (await pool.query<{ id: string }>(`SELECT id FROM app.users WHERE email = 'sara.thomas@company.example'`)).rows[0];

  await withTenantContext({ companyId: company.id, userId: admin.id, scopeAll: true }, async (client) => {
    const already = (await client.query<{ n: number }>(`SELECT count(*)::int AS n FROM app.scan_sessions WHERE app_version = $1`, [SEED_TAG])).rows[0].n;
    if (already > 0) {
      console.log(`Demo audit history already present (${already} sessions). Nothing to do.`);
      return;
    }
    const today = (await client.query<{ d: string }>(`SELECT current_date::text AS d`)).rows[0].d;
    const plan = (await client.query<{ id: string }>(`SELECT id FROM app.audit_plans WHERE plan_code = 'AP-0001'`)).rows[0];

    // Leaf locations with a countable number of assets
    const leaves = (
      await client.query<{ id: string; path: string; branch_id: string; n: number }>(
        `WITH counts AS (
           SELECT location_id, count(*)::int AS n FROM app.assets
            WHERE is_active = true AND status NOT IN ('disposed', 'reverted') GROUP BY location_id
         )
         SELECT l.id, l.path::text, l.branch_id, c.n
           FROM app.locations l JOIN counts c ON c.location_id = l.id
          WHERE l.is_active = true
            AND NOT EXISTS (SELECT 1 FROM app.locations k WHERE k.parent_id = l.id AND k.is_active)
            AND c.n BETWEEN 20 AND 4000
            AND NOT EXISTS (SELECT 1 FROM app.audit_tasks t WHERE t.location_id = l.id AND t.status IN ('in_progress', 'on_hold', 'to_review'))
          ORDER BY c.n ASC
          LIMIT 30`,
      )
    ).rows;
    if (leaves.length === 0) throw new Error('No suitable locations found.');

    const counters = (
      await client.query<{ id: string; branch_ids: string[] }>(
        `SELECT u.id, COALESCE(array_agg(us.branch_id) FILTER (WHERE us.branch_id IS NOT NULL), '{}') AS branch_ids
           FROM app.users u
           JOIN app.roles r ON r.id = u.role_id AND r.name IN ('Auditor', 'Regional Auditor')
           LEFT JOIN app.user_scopes us ON us.user_id = u.id
          WHERE u.status = 'active'
          GROUP BY u.id`,
      ).catch(async () =>
        client.query<{ id: string; branch_ids: string[] }>(
          `SELECT u.id, '{}'::uuid[] AS branch_ids FROM app.users u JOIN app.roles r ON r.id = u.role_id AND r.name IN ('Auditor', 'Regional Auditor') WHERE u.status = 'active'`,
        ),
      )
    ).rows;
    const devices = (await client.query<{ id: string; branch_id: string }>(`SELECT id, branch_id FROM app.devices WHERE status = 'active'`)).rows;

    let approved = 0;
    let review = 0;
    const plannedStates: Array<'approved' | 'review' | 'on_hold' | 'scanning'> = leaves.map((_, i) => {
      if (i >= leaves.length - 2) return 'scanning';
      if (i === leaves.length - 3) return 'on_hold';
      if (i >= leaves.length - 6) return 'review';
      return 'approved';
    });

    for (let i = 0; i < leaves.length; i++) {
      const loc = leaves[i];
      const state = plannedStates[i];
      const daysAgo = state === 'approved' ? 29 - Math.floor((i * 28) / Math.max(1, leaves.length - 6)) : state === 'review' ? 1 : 0;
      const day = addDays(today, -Math.max(0, daysAgo));
      const counter = counters.find((c) => c.branch_ids.includes(loc.branch_id)) ?? counters[i % counters.length];
      const device = devices.find((d) => d.branch_id === loc.branch_id) ?? devices[0];
      const startedAt = new Date(`${day}T0${7 + (i % 3)}:${10 + (i % 40)}:00+04:00`);
      const finishedAt = new Date(startedAt.getTime() + (20 + (i % 50)) * 60_000);

      const task = (
        await client.query<{ id: string }>(
          `INSERT INTO app.audit_tasks (company_id, plan_id, location_id, location_path, due_date, assigned_user_id, assigned_device_id, expected_count, status, started_at, created_by, updated_by)
           SELECT $1, $2, l.id, l.path, $4::date, $5, $6, $7, 'not_started', $8, $9, $9 FROM app.locations l WHERE l.id = $3 RETURNING id`,
          [company.id, plan?.id ?? null, loc.id, day, counter.id, device.id, loc.n, startedAt, admin.id],
        )
      ).rows[0];
      const code = await nextNumber(client, 'audit_session', 'AUD-');
      const session = (
        await client.query<{ id: string }>(
          `INSERT INTO app.scan_sessions (company_id, session_code, purpose, audit_task_id, location_id, location_path, started_by, device_id, rfid_power_dbm,
             status, started_at, expected_count, client_session_id, app_version, created_by, updated_by)
           SELECT $1, $2, 'audit', $3, l.id, l.path, $5, $6, 27, 'scanning', $7, $8, $9, $10, $5, $5 FROM app.locations l WHERE l.id = $4 RETURNING id`,
          [company.id, code, task.id, loc.id, counter.id, device.id, startedAt, loc.n, randomUUID(), SEED_TAG],
        )
      ).rows[0];
      await client.query(`UPDATE app.audit_tasks SET status = 'in_progress', latest_session_id = $2 WHERE id = $1`, [task.id, session.id]);

      // Found = all assets except a deterministic few (missing); live sessions are partially counted
      const missingEvery = 40 + (i % 5) * 15; // ~1–2.5% missing
      const foundShare = state === 'scanning' ? 0.55 + (i % 3) * 0.1 : 1;
      await client.query(
        `INSERT INTO app.audit_results (company_id, session_id, asset_id, epc, result, book_value, read_count, rssi_best, seen_at, created_by, updated_by)
         SELECT $1, $2, a.id, a.current_epc, 'found', a.book_value, 1 + (abs(hashtext(a.id::text)) % 9), -40 - (abs(hashtext(a.id::text)) % 35),
                $3::timestamptz + ((abs(hashtext(a.id::text)) % 1200) || ' seconds')::interval, $4, $4
           FROM (SELECT a.*, row_number() OVER (ORDER BY a.asset_code) AS rn, count(*) OVER () AS total
                   FROM app.assets a
                  WHERE a.is_active = true AND a.status NOT IN ('disposed', 'reverted', 'missing') AND a.location_id = $5) a
          WHERE a.rn % $6::int <> 0 AND a.rn <= ceil(a.total * $7::numeric)`,
        [company.id, session.id, startedAt, counter.id, loc.id, missingEvery, foundShare],
      );
      await client.query(
        `UPDATE app.scan_sessions SET tags_read_count = (SELECT count(*) FROM app.audit_results WHERE session_id = $1),
                total_reads = (SELECT COALESCE(sum(read_count), 0) FROM app.audit_results WHERE session_id = $1)
          WHERE id = $1`,
        [session.id],
      );
      await recomputeSessionCounts(client, session.id);
      if (state === 'scanning') continue;

      // Finish: missing rows, one unknown tag on some sessions
      await client.query(
        `INSERT INTO app.audit_results (company_id, session_id, asset_id, epc, result, home_location_id, book_value, created_by, updated_by)
         SELECT $1, $2, a.id, a.current_epc, 'missing', a.location_id, a.book_value, $4, $4
           FROM app.assets a
          WHERE a.is_active = true AND a.status NOT IN ('disposed', 'reverted') AND a.location_id = $3
            AND NOT EXISTS (SELECT 1 FROM app.audit_results r WHERE r.session_id = $2 AND r.asset_id = a.id)`,
        [company.id, session.id, loc.id, counter.id],
      );
      if (i % 3 === 0) {
        await client.query(
          `INSERT INTO app.audit_results (company_id, session_id, epc, result, read_count, rssi_best, seen_at, created_by, updated_by)
           VALUES ($1, $2, $3, 'unknown', 2, -66, $4, $5, $5)`,
          [company.id, session.id, `E2801160600DEMO${String(i).padStart(9, '0')}`, finishedAt, counter.id],
        );
      }
      await recomputeSessionCounts(client, session.id);
      await client.query(
        `UPDATE app.scan_sessions SET status = 'on_hold', finished_at = $2, report_generated_at = $2,
                duration_seconds = EXTRACT(EPOCH FROM ($2::timestamptz - started_at))::int WHERE id = $1`,
        [session.id, finishedAt],
      );
      await client.query(`UPDATE app.audit_tasks SET status = 'on_hold' WHERE id = $1`, [task.id]);
      if (state === 'on_hold') continue;

      // Counter resolves everything on the handheld and confirms the report
      await client.query(
        `UPDATE app.audit_results SET action_taken = CASE result WHEN 'missing' THEN 'confirmed_missing'::app.audit_action ELSE 'reported'::app.audit_action END,
                action_by = $2, action_at = $3
          WHERE session_id = $1 AND result IN ('missing', 'unknown') AND action_taken = 'none'`,
        [session.id, counter.id, finishedAt],
      );
      await client.query(
        `UPDATE app.scan_sessions SET status = 'submitted', submitted_at = $2, report_confirmed_by = $3, report_confirmed_at = $2,
                counter_note = 'Counted with the room door closed; shelves checked twice.' WHERE id = $1`,
        [session.id, finishedAt, counter.id],
      );
      await client.query(`UPDATE app.audit_tasks SET status = 'to_review', submitted_at = $2 WHERE id = $1`, [task.id, finishedAt]);
      if (state === 'review') {
        review += 1;
        continue;
      }
      // Historic review: missing accepted (keeps existing asset statuses unchanged in demo data)
      await client.query(`UPDATE app.audit_results SET review_decision = 'accept' WHERE session_id = $1 AND result = 'missing'`, [session.id]);
      await applyApproval(client, { companyId: company.id, userId: admin.id }, session.id, { reviewerId: admin.id, comment: 'Reviewed (demo history)' });
      await client.query(`UPDATE app.scan_sessions SET reviewed_at = $2 WHERE id = $1`, [session.id, new Date(finishedAt.getTime() + 3 * 3600_000)]);
      approved += 1;
    }
    console.log(`Seeded demo audit history: ${leaves.length} sessions (${approved} approved, ${review} waiting for review, 1 on hold, 2 live).`);
  });
  await pool.end();
}

main().catch(async (err) => {
  console.error(err);
  await pool.end();
  process.exit(1);
});
