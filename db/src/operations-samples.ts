/**
 * DEVELOPMENT ONLY: gives the synthetic company consistent Operations history
 * (transfer lines, check-out records, open service visits, leaving dates, contracts, due dates).
 * Idempotent: it only fills what has no record yet. Never run against a real installation.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import pg from 'pg';

export async function seedOperationsSamples(client: pg.Client | pg.PoolClient, companyId: string): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  const one = async <T extends pg.QueryResultRow>(sql: string, params: unknown[] = []) => (await client.query<T>(sql, params)).rows[0];
  await client.query(`SELECT set_config('app.company_id', $1, true), set_config('app.scope_all', 'true', true)`, [companyId]);
  await client.query(`SELECT app.seed_operations_defaults($1)`, [companyId]);
  // Numbering must continue after codes that already exist (a fresh database is seeded after the migrations ran)
  await client.query(
    `UPDATE app.numbering_rules n SET next_value = GREATEST(n.next_value, 1 + COALESCE((
       SELECT max(substring(c.checkout_code FROM '(\\d+)$')::bigint) FROM app.checkouts c WHERE c.company_id = n.company_id), 0))
      WHERE n.company_id = $1 AND n.id_kind = 'checkout'`,
    [companyId],
  );
  await client.query(
    `UPDATE app.numbering_rules n SET next_value = GREATEST(n.next_value, 1 + COALESCE((
       SELECT max(substring(t.transfer_code FROM '(\\d+)$')::bigint) FROM app.transfers t WHERE t.company_id = n.company_id), 0))
      WHERE n.company_id = $1 AND n.id_kind = 'transfer'`,
    [companyId],
  );

  const userFor = async (role: string) =>
    (await one<{ id: string }>(`SELECT u.id FROM app.users u JOIN app.roles r ON r.id = u.role_id WHERE u.company_id = $1 AND r.name = $2 AND u.status = 'active' ORDER BY u.created_at, u.id LIMIT 1`, [companyId, role]))?.id;
  const admin = await userFor('Company Admin');
  if (!admin) throw new Error('Seed users first.');
  const keeper = (await userFor('Store Keeper')) ?? admin;
  const manager = (await userFor('Branch Manager')) ?? admin;

  // 1. Transfer lines for transfers that claim items but have none
  const transfers = (
    await client.query<{ id: string; transfer_code: string; status: string; from_branch_id: string; to_branch_id: string; item_count: number; discrepancy_count: number }>(
      `SELECT t.id, t.transfer_code, t.status::text, t.from_branch_id, t.to_branch_id, t.item_count, t.discrepancy_count
         FROM app.transfers t WHERE t.company_id = $1 AND NOT EXISTS (SELECT 1 FROM app.transfer_items i WHERE i.transfer_id = t.id)
        ORDER BY t.transfer_code`,
      [companyId],
    )
  ).rows;
  out.transferLines = 0;
  for (const t of transfers) {
    const done = t.status === 'received' || t.status === 'partially_received';
    const missing = t.status === 'partially_received' ? t.discrepancy_count : 0;
    // Received lines are assets already at the destination; the rest are still at (or left from) the sender
    const parts = done ? [{ branch: t.to_branch_id, n: t.item_count - missing, kind: 'received' }, { branch: t.from_branch_id, n: missing, kind: 'missing' }]
      : [{ branch: t.from_branch_id, n: t.item_count, kind: t.status === 'in_transit' ? 'moving' : 'listed' }];
    const gone = t.status !== 'requested' && t.status !== 'approved';
    for (const p of parts.filter((x) => x.n > 0)) {
      const r = await client.query(
        `INSERT INTO app.transfer_items (company_id, transfer_id, asset_id, dispatched, dispatched_at, received, received_at, result, is_open, previous_status, created_by)
         SELECT $1, $2, a.id, $5, CASE WHEN $5 THEN now() - interval '6 days' END, $6, CASE WHEN $6 THEN now() - interval '5 days' END,
                $7::app.transfer_item_result, $8, a.status, $9
           FROM app.assets a
          WHERE a.company_id = $1 AND a.branch_id = $3 AND a.is_active AND a.status IN ('in_use', 'in_store')
            AND NOT EXISTS (SELECT 1 FROM app.operation_locks l WHERE l.asset_id = a.id)
            AND NOT EXISTS (SELECT 1 FROM app.transfer_items i WHERE i.asset_id = a.id)
          ORDER BY a.asset_code DESC LIMIT $4`,
        [companyId, t.id, p.branch, p.n, gone, p.kind === 'received', p.kind === 'received' ? 'received' : p.kind === 'missing' ? 'missing' : 'pending', p.kind !== 'received', keeper],
      );
      out.transferLines += r.rowCount ?? 0;
    }
    // Assets that left and have not arrived are in transit
    await client.query(
      `UPDATE app.assets a SET status = 'in_transit' FROM app.transfer_items i
        WHERE i.transfer_id = $1 AND i.asset_id = a.id AND i.is_open AND i.dispatched`,
      [t.id],
    );
    await client.query(
      `UPDATE app.transfers t SET
          item_count = (SELECT count(*) FROM app.transfer_items i WHERE i.transfer_id = t.id),
          discrepancy_count = (SELECT count(*) FROM app.transfer_items i WHERE i.transfer_id = t.id AND i.result IN ('missing', 'extra', 'damaged') AND i.resolution IS NULL),
          approved_by = CASE WHEN t.status <> 'requested' THEN COALESCE(t.approved_by, $2) END,
          approved_at = CASE WHEN t.status <> 'requested' THEN COALESCE(t.approved_at, now() - interval '7 days') END,
          dispatched_by = CASE WHEN $4 THEN COALESCE(t.dispatched_by, $3) END,
          dispatched_at = CASE WHEN $4 THEN COALESCE(t.dispatched_at, now() - interval '6 days') END,
          received_by = CASE WHEN $5 THEN COALESCE(t.received_by, $3) END,
          received_at = CASE WHEN $5 THEN COALESCE(t.received_at, now() - interval '5 days') END
        WHERE t.id = $1`,
      [t.id, manager, keeper, gone, done],
    );
  }

  // Requests still waiting need their approval step
  await client.query(
    `INSERT INTO app.approvals (company_id, entity_type, entity_id, step, approver_role_id, requested_by, created_by, updated_by)
SELECT t.company_id, 'transfer', t.id, (s.step->>'step')::int, (s.step->>'role_id')::uuid, t.requested_by, t.requested_by, t.requested_by
  FROM app.transfers t
  JOIN LATERAL (
    SELECT r.steps FROM app.approval_rules r
     WHERE r.company_id = t.company_id AND r.entity_type = 'transfer'
     ORDER BY COALESCE(r.min_value, 0) LIMIT 1
  ) rule ON true
  CROSS JOIN LATERAL jsonb_array_elements(rule.steps) AS s(step)
 WHERE t.company_id = $1 AND t.status = 'requested'
   AND NOT EXISTS (SELECT 1 FROM app.approvals a WHERE a.entity_type = 'transfer' AND a.entity_id = t.id)`,
    [companyId],
  );

  // A request cannot be dated after its own approval or scans
  await client.query(
    `UPDATE app.transfers SET created_at = LEAST(approved_at, dispatched_at, received_at) - interval '1 day'
      WHERE company_id = $1 AND created_at > LEAST(approved_at, dispatched_at, received_at)`,
    [companyId],
  );

  // 2. Check-out records for assets flagged "checked out" with none
  const co = await client.query(
    `WITH orphan AS (
       SELECT a.id, COALESCE(a.custodian_employee_id, (SELECT e.id FROM app.employees e WHERE e.company_id = $1 AND e.is_active AND e.left_on IS NULL ORDER BY e.employee_code LIMIT 1)) AS custodian_employee_id,
              row_number() OVER (ORDER BY a.asset_code) AS n
         FROM app.assets a
        WHERE a.company_id = $1 AND a.is_active AND a.status = 'checked_out'
          AND NOT EXISTS (SELECT 1 FROM app.checkouts c WHERE c.asset_id = a.id AND c.checked_in_at IS NULL)
     ), base AS (
       SELECT next_value FROM app.numbering_rules WHERE company_id = $1 AND id_kind = 'checkout' AND branch_id IS NULL
     ), dated AS (
       SELECT o.*, CASE WHEN o.n % 200 = 0 THEN now() - make_interval(days => 1 + (o.n % 12)::int)
                        ELSE now() + make_interval(days => 1 + (o.n % 90)::int) END AS due_at
         FROM orphan o
     )
     INSERT INTO app.checkouts (company_id, checkout_code, asset_id, employee_id, checked_out_at, checked_out_by, due_at, status, previous_status, previous_custodian_id, created_by)
     SELECT $1, 'CHK-' || lpad((base.next_value + d.n - 1)::text, 5, '0'), d.id, d.custodian_employee_id,
            LEAST(now(), d.due_at) - make_interval(days => 20 + (d.n % 40)::int), $2, d.due_at, 'checked_out', 'in_use', d.custodian_employee_id, $2
       FROM dated d, base`,
    [companyId, keeper],
  );
  out.checkouts = co.rowCount ?? 0;
  await client.query(
    `UPDATE app.assets a SET custodian_employee_id = c.employee_id FROM app.checkouts c
      WHERE a.company_id = $1 AND c.asset_id = a.id AND c.checked_in_at IS NULL AND a.custodian_employee_id IS NULL`,
    [companyId],
  );
  await client.query(
    `UPDATE app.numbering_rules SET next_value = GREATEST(next_value, next_value + $2) WHERE company_id = $1 AND id_kind = 'checkout' AND branch_id IS NULL`,
    [companyId, out.checkouts],
  );
  // Older seeded check-outs: the asset must say so too
  await client.query(
    `UPDATE app.assets a SET status = 'checked_out' FROM app.checkouts c
      WHERE c.company_id = $1 AND c.asset_id = a.id AND c.checked_in_at IS NULL AND c.status = 'checked_out' AND a.status IN ('in_use', 'in_store')`,
    [companyId],
  );

  // 3. An open service visit for every asset under maintenance
  const visits = await client.query(
    `WITH v AS (SELECT array_agg(id ORDER BY code) AS ids FROM app.vendors WHERE company_id = $1 AND is_service_provider AND is_active),
          orphan AS (
       SELECT a.id, row_number() OVER (ORDER BY a.asset_code) AS n FROM app.assets a
        WHERE a.company_id = $1 AND a.is_active AND a.status = 'under_repair'
          AND NOT EXISTS (SELECT 1 FROM app.operation_locks l WHERE l.asset_id = a.id)
     )
     INSERT INTO app.maintenance_logs (company_id, asset_id, kind, state, sent_on, previous_status, vendor_id, what_was_done, created_by)
     SELECT $1, o.id, 'corrective', 'open', current_date - (1 + (o.n % 30))::int, 'in_use',
            v.ids[1 + (o.n % GREATEST(1, cardinality(v.ids)))::int], 'Sent for repair', $2
       FROM orphan o, v`,
    [companyId, keeper],
  );
  out.serviceVisits = visits.rowCount ?? 0;

  // 4. A few people are leaving soon
  const leaving = await client.query(
    `WITH pick AS (
       SELECT e.id, row_number() OVER (ORDER BY e.employee_code) AS n FROM app.employees e
        WHERE e.company_id = $1 AND e.is_active AND e.left_on IS NULL
          AND EXISTS (SELECT 1 FROM app.checkouts c WHERE c.employee_id = e.id AND c.checked_in_at IS NULL)
          AND NOT EXISTS (SELECT 1 FROM app.employees x WHERE x.company_id = $1 AND x.left_on >= current_date)
        ORDER BY e.employee_code LIMIT 5
     )
     UPDATE app.employees e SET left_on = current_date + (4 * pick.n)::int + 1 FROM pick WHERE e.id = pick.id`,
    [companyId],
  );
  out.leaving = leaving.rowCount ?? 0;

  // 5. Service contracts
  const contracts = await client.query(
    `INSERT INTO app.service_contracts (company_id, vendor_id, name, starts_on, ends_on, value, currency, created_by)
     SELECT $1, v.id, v.name || ' service contract', current_date - 300, current_date + (CASE v.n WHEN 1 THEN 57 ELSE 207 END),
            CASE v.n WHEN 1 THEN 48000 ELSE 36000 END, (SELECT base_currency FROM app.companies WHERE id = $1), $2
       FROM (SELECT id, name, row_number() OVER (ORDER BY code) AS n FROM app.vendors WHERE company_id = $1 AND is_service_provider AND is_active ORDER BY code LIMIT 2) v
      WHERE NOT EXISTS (SELECT 1 FROM app.service_contracts WHERE company_id = $1)`,
    [companyId, admin],
  );
  out.contracts = contracts.rowCount ?? 0;

  // 6. Per-asset due dates; a few already overdue so the list has something to act on
  const added = await one<{ n: number }>(
    `SELECT COALESCE(sum(app.sync_maintenance_due(id)), 0)::int AS n FROM app.maintenance_schedules WHERE company_id = $1`,
    [companyId],
  );
  out.dueDates = added.n;
  if (added.n > 0) {
    await client.query(
      `UPDATE app.maintenance_due d SET next_due_date = current_date - (1 + abs(hashtext(d.asset_id::text)) % 19)
        WHERE d.company_id = $1 AND abs(hashtext(d.id::text)) % 400 = 0`,
      [companyId],
    );
  }

  // 7. Not-received lines of seeded transfers are watched, as the live flow does
  await client.query(
    `INSERT INTO app.watchlists (company_id, name, mode, asset_ids, push_branch_ids, alert_user_ids, alert_channels, alert_branch_manager, created_by)
     SELECT $1, 'Transfer discrepancies', 'assets', array_agg(i.asset_id), '{}', '{}', ARRAY['in_app']::app.notification_channel[], true, $2
       FROM app.transfer_items i
      WHERE i.company_id = $1 AND i.result = 'missing' AND i.resolution IS NULL
     HAVING count(*) > 0 AND NOT EXISTS (SELECT 1 FROM app.watchlists WHERE company_id = $1 AND name = 'Transfer discrepancies')`,
    [companyId, admin],
  );
  out.disposals = await seedDisposals(client, companyId, admin);
  return out;
}

/** One request in each state the Disposals tab shows, with matching approvals and asset records. */
async function seedDisposals(client: pg.Client | pg.PoolClient, companyId: string, requester: string): Promise<number> {
  const any = await client.query(`SELECT 1 FROM app.disposals WHERE company_id = $1 AND method <> 'write_off' LIMIT 1`, [companyId]);
  if (any.rowCount) return 0;
  const approver = async (role: string) =>
    (
      await client.query<{ id: string; role_id: string; branch_id: string | null }>(
        `SELECT u.id, u.role_id, (SELECT s.branch_id FROM app.user_scopes s WHERE s.user_id = u.id AND s.branch_id IS NOT NULL LIMIT 1) AS branch_id
           FROM app.users u JOIN app.roles r ON r.id = u.role_id
          WHERE u.company_id = $1 AND r.name = $2 AND u.status = 'active' AND u.id <> $3 ORDER BY u.created_at, u.id LIMIT 1`,
        [companyId, role, requester],
      )
    ).rows[0];
  const manager = await approver('Branch Manager');
  const finance = await approver('Finance');
  if (!manager || !finance) return 0;

  const samples = [
    { status: 'completed', method: 'sale', reason: 'end_of_life', assets: 1, age: 21, decisions: ['approved', 'approved'], sale: 2200, closed: null },
    { status: 'rejected', method: 'return_to_vendor', reason: 'beyond_repair', assets: 1, age: 15, decisions: ['rejected', 'skipped'], sale: null, closed: 'Still under warranty; send for repair.' },
    { status: 'approved', method: 'scrap', reason: 'beyond_repair', assets: 5, age: 7, decisions: ['approved', 'approved'], sale: null, closed: null },
    { status: 'pending_approval', method: 'donate', reason: 'end_of_life', assets: 3, age: 3, decisions: ['approved', 'pending'], sale: null, closed: null },
  ];
  let made = 0;
  for (const s of samples) {
    const assets = (
      await client.query<{ id: string; branch_id: string; book_value: string | null }>(
        `SELECT a.id, a.branch_id, a.book_value::text FROM app.assets a
          WHERE a.company_id = $1 AND a.is_active AND a.status IN ('in_use', 'in_store')
            AND a.branch_id = COALESCE($2::uuid, (SELECT id FROM app.branches WHERE company_id = $1 ORDER BY code LIMIT 1))
            AND NOT EXISTS (SELECT 1 FROM app.operation_locks l WHERE l.asset_id = a.id)
            AND NOT EXISTS (SELECT 1 FROM app.transfer_items i WHERE i.asset_id = a.id)
          ORDER BY a.asset_code DESC LIMIT $3`,
        [companyId, manager.branch_id, s.assets],
      )
    ).rows;
    if (assets.length === 0) continue;
    const ids = assets.map((a) => a.id);
    const code = (
      await client.query<{ code: string }>(
        `UPDATE app.numbering_rules SET next_value = next_value + 1 WHERE company_id = $1 AND id_kind = 'disposal' AND branch_id IS NULL
         RETURNING 'DS-' || lpad((next_value - 1)::text, 4, '0') AS code`,
        [companyId],
      )
    ).rows[0]?.code;
    if (!code) return made;
    const id = (
      await client.query<{ id: string }>(
        `INSERT INTO app.disposals (company_id, disposal_code, asset_ids, method, reason_code, book_value_total, sale_value, currency, status, requested_by, branch_id,
                                    closed_reason, approved_at, collection_date, collected_by, completed_at, created_at, created_by, updated_by)
         VALUES ($1, $2, $3::uuid[], $4::app.disposal_method, $5, $6, $7, (SELECT base_currency FROM app.companies WHERE id = $1), $8::app.disposal_status, $9, $10, $11,
                 CASE WHEN $8 IN ('approved', 'completed') THEN now() - make_interval(days => $12::int - 2) END,
                 CASE $8 WHEN 'approved' THEN current_date + 4 WHEN 'completed' THEN current_date - 10 END,
                 CASE WHEN $8 = 'completed' THEN 'Gulf Surplus Traders' END,
                 CASE WHEN $8 = 'completed' THEN now() - interval '10 days' END,
                 now() - make_interval(days => $12::int), $9, $9) RETURNING id`,
        [companyId, code, ids, s.method, s.reason, assets.reduce((n, a) => n + Number(a.book_value ?? 0), 0), s.sale, s.status, requester, assets[0].branch_id, s.closed, s.age],
      )
    ).rows[0].id;
    for (const [i, who] of [manager, finance].entries()) {
      const decision = s.decisions[i];
      const decided = decision === 'approved' || decision === 'rejected';
      await client.query(
        `INSERT INTO app.approvals (company_id, entity_type, entity_id, step, approver_role_id, requested_by, decision, approver_user_id, comment, decided_at, created_by, updated_by)
         VALUES ($1, 'disposal', $2, $3, $4, $5, $6::app.approval_decision, $7, $8, CASE WHEN $7::uuid IS NOT NULL THEN now() - make_interval(days => $9::int) END, $5, $5)`,
        [companyId, id, i + 1, who.role_id, requester, decision, decided ? who.id : null, decision === 'rejected' ? s.closed : null, Math.max(0, s.age - 1 - i)],
      );
    }
    await client.query(
      `INSERT INTO app.asset_history (company_id, asset_id, event_type, payload, actor_user_id, occurred_at)
       SELECT $1, x, 'disposal_requested', jsonb_build_object('request', $2::text, 'method', $3::text), $4, now() - make_interval(days => $5::int) FROM unnest($6::uuid[]) x`,
      [companyId, code, s.method, requester, s.age, ids],
    );
    if (s.status === 'completed') {
      await client.query(`UPDATE app.asset_tags SET state = 'voided', ended_at = now(), end_reason = $2 WHERE asset_id = ANY($1::uuid[]) AND state = 'active'`, [ids, `Disposed (${code})`]);
      await client.query(
        `UPDATE app.assets SET status = 'disposed', disposed_at = now() - interval '10 days', current_epc = NULL,
                tag_state = CASE WHEN tag_state = 'not_tagged' THEN tag_state ELSE 'voided'::app.tag_state END, custodian_employee_id = NULL
          WHERE id = ANY($1::uuid[])`,
        [ids],
      );
      await client.query(`DELETE FROM app.maintenance_due WHERE asset_id = ANY($1::uuid[])`, [ids]);
      await client.query(
        `INSERT INTO app.asset_history (company_id, asset_id, event_type, payload, actor_user_id, occurred_at)
         SELECT $1, x, 'disposed', jsonb_build_object('request', $2::text), $3, now() - interval '10 days' FROM unnest($4::uuid[]) x`,
        [companyId, code, requester, ids],
      );
    }
    made += 1;
  }
  return made;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
  dotenv.config({ path: path.join(root, 'db', '.env') });
  if (process.env.NODE_ENV === 'production') throw new Error('Refusing to add sample data in production.');
  const client = new pg.Client({ connectionString: process.env.DATABASE_MIGRATOR_URL || process.env.DATABASE_URL || 'postgres://localhost:5432/rfidams' });
  await client.connect();
  try {
    await client.query('BEGIN');
    const company = (await client.query<{ id: string }>(`SELECT id FROM app.companies WHERE code = 'ACME-UAE'`)).rows[0];
    if (!company) throw new Error('Synthetic company ACME-UAE not found.');
    console.log(await seedOperationsSamples(client, company.id));
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    await client.end();
  }
}
