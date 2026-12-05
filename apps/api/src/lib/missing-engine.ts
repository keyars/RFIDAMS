import type { PoolClient } from 'pg';
import { chainFor, createApprovals, decideStep, skipPending, usersForRole, type Approver } from './approvals.js';
import { AuditHttpError, nextNumber, type ActorContext } from './audit-engine.js';

/**
 * Missing engine: opening cases, handheld sightings, recovery and write-off effects.
 * All functions run inside an existing tenant transaction (withTenantContext).
 */

export const OPEN_CASE = `('missing', 'watching', 'write_off_requested')`;
export const ACTIVE_WATCHLIST = (w: string) => `${w}.is_active AND (${w}.stop_after IS NULL OR ${w}.stop_after >= current_date)`;
/**
 * Joins watchlist w to the assets on it. The id array narrows candidates first (a fixed list's ids, or assets with an
 * open case for a filter list) so the row function never runs over the whole register.
 */
export const WATCHLIST_ASSETS = (w: string, a: string) =>
  `JOIN app.assets ${a} ON ${a}.id = ANY (CASE WHEN ${w}.mode = 'assets' THEN ${w}.asset_ids
     ELSE ARRAY(SELECT m.asset_id FROM app.missing_cases m WHERE m.status IN ('missing', 'watching', 'write_off_requested')) END)
   AND ${a}.is_active = true AND app.watchlist_has_asset(${w}, ${a})`;

// ---------------------------------------------------------------------------
// Settings and age buckets (companies.settings.missing)
// ---------------------------------------------------------------------------
export interface MissingSettings {
  ageBucketDays: number[];
  writeoffSuggestAfterDays: number;
  defaultWatchDays: number;
  hitDedupeMinutes: number;
  liveRefreshSeconds: number;
  autoRecoverFromAudit: boolean;
}

export async function getMissingSettings(client: PoolClient): Promise<MissingSettings> {
  const s = (await client.query<{ m: Record<string, unknown> | null; auto: boolean | null }>(
    `SELECT settings->'missing' AS m, (settings->'audit'->>'found_from_lost_auto_recover')::boolean AS auto FROM app.companies LIMIT 1`,
  )).rows[0];
  const m = s?.m ?? {};
  const days = Array.isArray(m.age_bucket_days) ? (m.age_bucket_days as number[]).filter((n) => Number.isInteger(n) && n > 0).sort((a, b) => a - b) : [];
  const num = (v: unknown, d: number) => (typeof v === 'number' && v >= 0 ? v : d);
  return {
    ageBucketDays: days.length > 0 ? days : [7, 30, 90],
    writeoffSuggestAfterDays: num(m.writeoff_suggest_after_days, 30),
    defaultWatchDays: num(m.default_watch_days, 30),
    hitDedupeMinutes: num(m.hit_dedupe_minutes, 10),
    liveRefreshSeconds: Math.max(5, num(m.live_refresh_seconds, 15)),
    autoRecoverFromAudit: s?.auto ?? true,
  };
}

export interface AgeBucket {
  key: string;
  label: string;
  /** Lower / upper bound in days; null upper bound = open-ended. */
  from: number;
  to: number | null;
}

export function ageBuckets(days: number[]): AgeBucket[] {
  const out: AgeBucket[] = days.map((to, i) => {
    const from = i === 0 ? 0 : days[i - 1] + 1;
    return { key: `${from}-${to}`, label: `${from}–${to} days`, from, to };
  });
  const last = days[days.length - 1];
  out.push({ key: `${last}-plus`, label: `Over ${last} days`, from: last + 1, to: null });
  return out;
}

/** SQL condition for a bucket. Bounds are validated integers, so inlining them is safe. */
export function ageSql(column: string, b: AgeBucket): string {
  const parts: string[] = [];
  if (b.from > 0) parts.push(`${column} < now() - interval '${b.from - 1} days'`);
  if (b.to !== null) parts.push(`${column} >= now() - interval '${b.to} days'`);
  return parts.length > 0 ? parts.join(' AND ') : 'true';
}

/** Reads a bucket back from its key ("8-30", "90-plus"), so deep links follow whatever the settings say. */
export function parseAgeKey(key: string): AgeBucket | null {
  const m = /^(\d{1,5})-(\d{1,5}|plus)$/.exec(key);
  if (!m) return null;
  const a = Number(m[1]);
  if (m[2] === 'plus') return { key, label: `Over ${a} days`, from: a + 1, to: null };
  return { key, label: `${a}–${m[2]} days`, from: a, to: Number(m[2]) };
}

// ---------------------------------------------------------------------------
// Scope helper
// ---------------------------------------------------------------------------
/**
 * Handheld reads are matched across all branches (a missing asset is often found in another one).
 * Temporarily lifts the branch-scope policy inside the current transaction.
 */
export async function elevated<T>(client: PoolClient, fn: () => Promise<T>): Promise<T> {
  const prev = (await client.query<{ v: string | null }>(`SELECT current_setting('app.scope_all', true) AS v`)).rows[0].v ?? 'false';
  await client.query(`SELECT set_config('app.scope_all', 'true', true)`);
  const out = await fn();
  await client.query(`SELECT set_config('app.scope_all', $1, true)`, [prev]);
  return out;
}

// ---------------------------------------------------------------------------
// Notifications (in-app only; no mail sender exists yet)
// ---------------------------------------------------------------------------
export async function notify(
  client: PoolClient,
  companyId: string,
  eventKey: string,
  userIds: string[],
  title: string,
  body: string,
  payload: Record<string, unknown>,
) {
  const ids = Array.from(new Set(userIds));
  if (ids.length === 0) return;
  await client.query(
    `INSERT INTO app.notifications (company_id, user_id, event_key, title, body, payload, channel, sent_at)
     SELECT $1, u, $2, $3, $4, $5::jsonb, 'in_app', now()
       FROM unnest($6::uuid[]) u
      WHERE COALESCE((SELECT in_app FROM app.notification_rules WHERE event_key = $2), true)`,
    [companyId, eventKey, title, body, JSON.stringify(payload), ids],
  );
}

async function branchManagers(client: PoolClient, branchId: string): Promise<string[]> {
  const role = (await client.query<{ id: string }>(`SELECT id FROM app.roles WHERE name = 'Branch Manager' LIMIT 1`)).rows[0];
  return role ? usersForRole(client, role.id, branchId) : [];
}

export async function logMissing(
  client: PoolClient,
  actor: ActorContext,
  action: string,
  summary: string,
  entity: { type: string; id: string | null; branchId?: string | null; deviceId?: string | null; category?: string },
) {
  await client.query(
    `INSERT INTO app.activity_log (company_id, actor_user_id, actor_device_id, ip, category, module, action, entity_type, entity_id, branch_id, summary)
     VALUES ($1, $2, $3, $4::inet, $5, 'missing', $6, $7, $8, $9, $10)`,
    [actor.companyId, actor.userId || null, entity.deviceId ?? null, actor.ip ?? null, entity.category ?? 'data', action, entity.type, entity.id, entity.branchId ?? null, summary],
  );
}

// ---------------------------------------------------------------------------
// Opening cases
// ---------------------------------------------------------------------------
export async function openCases(client: PoolClient, actor: ActorContext, assetIds: string[], opts: { sessionId: string | null; at: Date; createdBy: string }): Promise<number> {
  if (assetIds.length === 0) return 0;
  // Insert first so previous_status captures the status before it changes
  const ins = await client.query<{ asset_id: string }>(
    `INSERT INTO app.missing_cases (company_id, asset_id, opened_by_session_id, last_seen_at, last_seen_location_id, missing_since, book_value, status, previous_status, created_by, updated_by)
     SELECT $1, a.id, $2, a.last_seen_at, a.location_id, $3, a.book_value, 'missing', NULLIF(a.status, 'missing'), $4, $4
       FROM app.assets a
      WHERE a.id = ANY($5::uuid[]) AND a.status <> 'disposed'
        AND NOT EXISTS (SELECT 1 FROM app.missing_cases mc WHERE mc.asset_id = a.id AND mc.status IN ${OPEN_CASE})
     RETURNING asset_id`,
    [actor.companyId, opts.sessionId, opts.at, opts.createdBy, assetIds],
  );
  await client.query(
    `UPDATE app.assets SET status = 'missing', missing_since = COALESCE(missing_since, $2) WHERE id = ANY($1::uuid[]) AND status <> 'disposed'`,
    [assetIds, opts.at],
  );
  const opened = ins.rows.map((r) => r.asset_id);
  if (opened.length > 0) {
    const byBranch = await client.query<{ branch_id: string; name: string; n: number }>(
      `SELECT a.branch_id, b.name, count(*)::int AS n FROM app.assets a JOIN app.branches b ON b.id = a.branch_id
        WHERE a.id = ANY($1::uuid[]) GROUP BY 1, 2`,
      [opened],
    );
    for (const row of byBranch.rows) {
      await notify(client, actor.companyId, 'asset_missing', await branchManagers(client, row.branch_id), `${row.n} asset(s) marked missing`, `${row.name}: see the Missing workbench.`, { link: '/missing/workbench' });
    }
  }
  return opened.length;
}

// ---------------------------------------------------------------------------
// Recovery
// ---------------------------------------------------------------------------
export interface RecoverInput {
  caseId: string;
  method: 'audit_scan' | 'lookup_scan' | 'watchlist_hit' | 'transfer_receive' | 'manual';
  locationId: string | null;
  at: Date;
}

export async function recoverCases(
  client: PoolClient,
  actor: ActorContext,
  inputs: RecoverInput[],
  opts: { deviceId?: string | null; sessionId?: string | null; note?: string | null },
): Promise<string[]> {
  const recovered: string[] = [];
  for (const inp of inputs) {
    const c = (
      await client.query<{ id: string; asset_id: string; previous_status: string | null; disposal_id: string | null; book_value: string | null; asset_code: string; branch_id: string }>(
        `SELECT mc.id, mc.asset_id, mc.previous_status, mc.disposal_id, mc.book_value::text, a.asset_code, a.branch_id
           FROM app.missing_cases mc JOIN app.assets a ON a.id = mc.asset_id
          WHERE mc.id = $1 AND mc.status IN ${OPEN_CASE}
          FOR UPDATE OF mc`,
        [inp.caseId],
      )
    ).rows[0];
    if (!c) continue;
    await client.query(
      `UPDATE app.missing_cases
          SET status = 'recovered', recovered_at = $2, recovered_location_id = $3, recovered_method = $4::app.recovery_method,
              recovered_by = $5, recovered_device_id = $6, recovery_note = $7, disposal_id = NULL, updated_by = $5
        WHERE id = $1`,
      [c.id, inp.at, inp.locationId, inp.method, actor.userId, opts.deviceId ?? null, opts.note ?? null],
    );
    await client.query(
      // The status follows what is still open; a flow that has since ended is not brought back
      `UPDATE app.assets a SET missing_since = NULL, status = CASE
           WHEN a.status <> 'missing' THEN a.status
           WHEN EXISTS (SELECT 1 FROM app.checkouts x WHERE x.asset_id = a.id AND x.checked_in_at IS NULL AND x.status <> 'lost') THEN 'checked_out'
           WHEN EXISTS (SELECT 1 FROM app.maintenance_logs x WHERE x.asset_id = a.id AND x.state = 'open') THEN 'under_repair'
           WHEN EXISTS (SELECT 1 FROM app.transfer_items x WHERE x.asset_id = a.id AND x.is_open AND x.dispatched) THEN 'in_transit'
           WHEN $2 IN ('checked_out', 'under_repair', 'in_transit', 'missing', 'disposed') THEN 'in_use'
           ELSE COALESCE($2, 'in_use') END
        WHERE a.id = $1`,
      [c.asset_id, c.previous_status],
    );
    await client.query(
      `INSERT INTO app.asset_history (company_id, asset_id, event_type, payload, actor_user_id, device_id, scan_session_id, occurred_at)
       VALUES ($1, $2, 'recovered', jsonb_build_object('method', $3::text, 'note', $4::text), $5, $6, $7, $8)`,
      [actor.companyId, c.asset_id, inp.method, opts.note ?? null, actor.userId, opts.deviceId ?? null, opts.sessionId ?? null, inp.at],
    );
    if (c.disposal_id) await removeFromWriteOff(client, c.disposal_id, c.asset_id, Number(c.book_value ?? 0));
    await logMissing(client, actor, 'missing.recovered', `Recovered ${c.asset_code} (${inp.method.replace(/_/g, ' ')})`, {
      type: 'asset', id: c.asset_id, branchId: c.branch_id, deviceId: opts.deviceId, category: opts.deviceId ? 'device' : 'data',
    });
    recovered.push(c.asset_id);
  }
  return recovered;
}

/** A recovered asset leaves its pending write-off; an emptied request is cancelled. */
async function removeFromWriteOff(client: PoolClient, disposalId: string, assetId: string, value: number) {
  const d = (await client.query<{ asset_ids: string[] }>(`SELECT asset_ids FROM app.disposals WHERE id = $1 AND status = 'pending_approval' FOR UPDATE`, [disposalId])).rows[0];
  if (!d) return;
  const left = d.asset_ids.filter((x) => x !== assetId);
  if (left.length === 0) {
    await client.query(`UPDATE app.disposals SET status = 'cancelled' WHERE id = $1`, [disposalId]);
    await skipPending(client, 'write_off', disposalId);
  } else {
    await client.query(`UPDATE app.disposals SET asset_ids = $2::uuid[], book_value_total = GREATEST(0, COALESCE(book_value_total, 0) - $3) WHERE id = $1`, [disposalId, left, value]);
  }
}

// ---------------------------------------------------------------------------
// Sightings: the one path every handheld read goes through
// ---------------------------------------------------------------------------
export interface SightingRead {
  epc: string;
  rssi?: number | null;
  seenAt?: string | null;
}

export interface SightingNote {
  epc: string;
  assetCode: string;
  kind: 'watchlist' | 'recovered' | 'written_off';
}

export async function recordSightings(
  client: PoolClient,
  actor: ActorContext,
  opts: {
    device: { id: string; branch_id: string };
    locationId: string | null;
    sessionId?: string | null;
    source: 'audit' | 'tagging' | 'move' | 'find' | 'lookup';
    reads: SightingRead[];
    recover: boolean;
  },
): Promise<{ notes: SightingNote[]; recovered: number; hits: number }> {
  const notes: SightingNote[] = [];
  const now = Date.now();
  // One entry per EPC; ignore timestamps from the future (bad handheld clock)
  const byEpc = new Map<string, { at: Date; rssi: number | null }>();
  for (const r of opts.reads) {
    const t = r.seenAt ? new Date(r.seenAt).getTime() : now;
    const at = new Date(Number.isFinite(t) ? Math.min(t, now) : now);
    const cur = byEpc.get(r.epc);
    if (!cur || at > cur.at) byEpc.set(r.epc, { at, rssi: r.rssi ?? cur?.rssi ?? null });
  }
  if (byEpc.size === 0) return { notes, recovered: 0, hits: 0 };

  return elevated(client, async () => {
    const epcs = [...byEpc.keys()];
    const matched = (
      await client.query<{ epc: string; asset_id: string; asset_code: string; name: string; branch_id: string; status: string; case_id: string | null; missing_since: Date | null }>(
        `SELECT t.epc, a.id AS asset_id, a.asset_code, a.name, a.branch_id, a.status, mc.id AS case_id, mc.missing_since
           FROM app.asset_tags t
           JOIN app.assets a ON a.id = t.asset_id
           LEFT JOIN app.missing_cases mc ON mc.asset_id = a.id AND mc.status IN ${OPEN_CASE}
          WHERE t.state = 'active' AND t.epc = ANY($1::text[]) AND a.is_active = true`,
        [epcs],
      )
    ).rows;
    if (matched.length === 0) return { notes, recovered: 0, hits: 0 };

    const assetIds = matched.map((m) => m.asset_id);
    const times = matched.map((m) => byEpc.get(m.epc)!.at);
    const rssis = matched.map((m) => byEpc.get(m.epc)!.rssi);

    await client.query(
      `UPDATE app.assets a
          SET last_seen_at = x.at, last_seen_device_id = $3, last_seen_location_id = COALESCE($4::uuid, a.last_seen_location_id)
         FROM unnest($1::uuid[], $2::timestamptz[]) AS x(id, at)
        WHERE a.id = x.id AND (a.last_seen_at IS NULL OR a.last_seen_at < x.at)`,
      [assetIds, times, opts.device.id, opts.locationId],
    );

    // Which of these are on any active watchlist (decides the recovery "how")
    const watched = new Set(
      (
        await client.query<{ id: string }>(
          `SELECT DISTINCT a.id FROM app.assets a JOIN app.watchlists w ON ${ACTIVE_WATCHLIST('w')} AND app.watchlist_has_asset(w, a)
            WHERE a.id = ANY($1::uuid[])`,
          [assetIds],
        )
      ).rows.map((r) => r.id),
    );

    // A read older than the case (late offline upload) must not recover it
    const recoverable = opts.recover ? matched.filter((m) => m.case_id && byEpc.get(m.epc)!.at >= m.missing_since!) : [];
    const recoverableIds = recoverable.map((m) => m.asset_id);

    const settings = await getMissingSettings(client);
    // Hits only for watchlists pushed to this handheld's branch. Insert before recovery: filter lists need the open case.
    const hits = (
      await client.query<{ watchlist_id: string; asset_id: string; name: string; alert_user_ids: string[]; alert_branch_manager: boolean }>(
        `WITH ins AS (
           INSERT INTO app.watchlist_hits (company_id, watchlist_id, asset_id, seen_location_id, device_id, user_id, rssi, seen_at, session_id, source, marked_recovered)
           SELECT $1, w.id, a.id, $2, $3, $4, x.rssi, x.at, $5, $6, a.id = ANY($7::uuid[])
             FROM unnest($8::uuid[], $9::timestamptz[], $10::int[]) AS x(id, at, rssi)
             JOIN app.assets a ON a.id = x.id
             JOIN app.watchlists w ON ${ACTIVE_WATCHLIST('w')}
              AND (cardinality(w.push_branch_ids) = 0 OR $11::uuid = ANY(w.push_branch_ids))
              AND app.watchlist_has_asset(w, a)
            WHERE NOT EXISTS (
              SELECT 1 FROM app.watchlist_hits h
               WHERE h.watchlist_id = w.id AND h.asset_id = a.id AND h.device_id = $3
                 AND h.seen_at > x.at - make_interval(mins => $12) AND h.seen_at < x.at + make_interval(mins => $12))
           RETURNING watchlist_id, asset_id
         )
         SELECT i.watchlist_id, i.asset_id, w.name, w.alert_user_ids, w.alert_branch_manager
           FROM ins i JOIN app.watchlists w ON w.id = i.watchlist_id`,
        [actor.companyId, opts.locationId, opts.device.id, actor.userId, opts.sessionId ?? null, opts.source, recoverableIds, assetIds, times, rssis, opts.device.branch_id, settings.hitDedupeMinutes],
      )
    ).rows;

    for (const h of hits) {
      const m = matched.find((x) => x.asset_id === h.asset_id)!;
      const recipients = [...(h.alert_user_ids ?? []), ...(h.alert_branch_manager ? await branchManagers(client, m.branch_id) : [])];
      await notify(client, actor.companyId, 'watchlist_hit', recipients, `Watchlist item found: ${m.asset_code}`, `${m.name} was read by a handheld (${h.name}).`, { link: '/missing/workbench', assetId: m.asset_id });
    }

    const recovered = await recoverCases(
      client,
      actor,
      recoverable.map((m) => ({
        caseId: m.case_id!,
        method: watched.has(m.asset_id) ? 'watchlist_hit' : opts.source === 'audit' ? 'audit_scan' : 'lookup_scan',
        locationId: opts.locationId,
        at: byEpc.get(m.epc)!.at,
      })),
      { deviceId: opts.device.id, sessionId: opts.sessionId },
    );

    for (const m of matched) {
      if (m.status === 'disposed') notes.push({ epc: m.epc, assetCode: m.asset_code, kind: 'written_off' });
      else if (hits.some((h) => h.asset_id === m.asset_id)) notes.push({ epc: m.epc, assetCode: m.asset_code, kind: 'watchlist' });
      else if (recovered.includes(m.asset_id)) notes.push({ epc: m.epc, assetCode: m.asset_code, kind: 'recovered' });
    }
    for (const m of matched.filter((x) => x.status === 'disposed')) {
      await logMissing(client, actor, 'missing.written_off_seen', `Written-off asset ${m.asset_code} was read by a handheld`, { type: 'asset', id: m.asset_id, branchId: m.branch_id, deviceId: opts.device.id, category: 'device' });
    }
    return { notes, recovered: recovered.length, hits: hits.length };
  });
}

// ---------------------------------------------------------------------------
// Write-off
// ---------------------------------------------------------------------------
export interface WriteOffCase {
  caseId: string;
  assetId: string;
  assetCode: string;
  name: string;
  branchId: string;
  branchName: string;
  days: number;
  bookValue: number;
  requested: boolean;
  reauditPlanned: boolean;
}

/** Loads open cases within the caller's scope; fails if any of them is not available. */
export async function loadOpenCases(client: PoolClient, caseIds: string[], lock = false): Promise<WriteOffCase[]> {
  const ids = Array.from(new Set(caseIds));
  const rows = (
    await client.query<{ id: string; asset_id: string; asset_code: string; name: string; branch_id: string; branch_name: string; days: number; book_value: string | null; status: string; reaudit: boolean }>(
      `SELECT mc.id, mc.asset_id, a.asset_code, a.name, a.branch_id, b.name AS branch_name,
              GREATEST(0, floor(extract(epoch FROM now() - mc.missing_since) / 86400))::int AS days,
              mc.book_value::text, mc.status::text,
              EXISTS (SELECT 1 FROM app.audit_tasks t WHERE t.id = mc.reaudit_task_id AND t.status IN ('not_started', 'in_progress', 'on_hold')) AS reaudit
         FROM app.missing_cases mc
         JOIN app.assets a ON a.id = mc.asset_id
         JOIN app.branches b ON b.id = a.branch_id
        WHERE mc.id = ANY($1::uuid[]) AND mc.status IN ${OPEN_CASE}
        ORDER BY a.asset_code${lock ? ' FOR UPDATE OF mc' : ''}`,
      [ids],
    )
  ).rows;
  if (rows.length !== ids.length) {
    throw new AuditHttpError(409, 'Some of the selected assets are no longer missing or are outside your branches. Refresh and select again.');
  }
  return rows.map((r) => ({
    caseId: r.id,
    assetId: r.asset_id,
    assetCode: r.asset_code,
    name: r.name,
    branchId: r.branch_id,
    branchName: r.branch_name,
    days: r.days,
    bookValue: Number(r.book_value ?? 0),
    requested: r.status === 'write_off_requested',
    reauditPlanned: r.reaudit,
  }));
}

export function groupByBranch(cases: WriteOffCase[]) {
  const map = new Map<string, WriteOffCase[]>();
  for (const c of cases) map.set(c.branchId, [...(map.get(c.branchId) ?? []), c]);
  return [...map.values()].map((items) => ({
    branchId: items[0].branchId,
    branchName: items[0].branchName,
    items,
    value: Math.round(items.reduce((s, c) => s + c.bookValue, 0) * 100) / 100,
  }));
}

export async function createWriteOffs(client: PoolClient, actor: ActorContext, input: { caseIds: string[]; reasonCode: string; note: string | null }) {
  const reason = await client.query(`SELECT 1 FROM app.lookup_values WHERE list_type = 'write_off_reason' AND code = $1 AND is_active = true`, [input.reasonCode]);
  if (!reason.rowCount) throw new AuditHttpError(400, 'Choose a write-off reason.');
  const cases = await loadOpenCases(client, input.caseIds, true);
  const taken = cases.filter((c) => c.requested);
  if (taken.length > 0) throw new AuditHttpError(409, `${taken.map((c) => c.assetCode).slice(0, 5).join(', ')} already on a write-off request.`);
  const currency = (await client.query<{ c: string }>(`SELECT base_currency AS c FROM app.companies LIMIT 1`)).rows[0].c;

  const created: Array<{ id: string; code: string; branchName: string; assets: number; value: number }> = [];
  for (const g of groupByBranch(cases)) {
    const chain = await chainFor(client, 'write_off', g.value);
    const code = await nextNumber(client, 'write_off', 'WO-');
    const id = (
      await client.query<{ id: string }>(
        `INSERT INTO app.disposals (company_id, disposal_code, asset_ids, method, reason_code, evidence_note, book_value_total, currency, status, requested_by, branch_id, created_by, updated_by)
         VALUES ($1, $2, $3::uuid[], 'write_off', $4, $5, $6, $7, 'pending_approval', $8, $9, $8, $8) RETURNING id`,
        [actor.companyId, code, g.items.map((c) => c.assetId), input.reasonCode, input.note, g.value, currency, actor.userId, g.branchId],
      )
    ).rows[0].id;
    await createApprovals(client, actor, 'write_off', id, chain);
    await client.query(`UPDATE app.missing_cases SET status = 'write_off_requested', disposal_id = $2, updated_by = $3 WHERE id = ANY($1::uuid[])`, [g.items.map((c) => c.caseId), id, actor.userId]);
    await client.query(
      `INSERT INTO app.asset_history (company_id, asset_id, event_type, payload, actor_user_id, occurred_at)
       SELECT $1, x, 'disposal_requested', jsonb_build_object('request', $2::text, 'method', 'write_off'), $3, now() FROM unnest($4::uuid[]) x`,
      [actor.companyId, code, actor.userId, g.items.map((c) => c.assetId)],
    );
    const first = (await usersForRole(client, chain[0].roleId, g.branchId)).filter((u) => u !== actor.userId);
    await notify(client, actor.companyId, 'writeoff_requested', first, `${code} needs your approval`, `${g.items.length} asset(s) in ${g.branchName}.`, { link: '/missing/write-offs', disposalId: id });
    await logMissing(client, actor, 'writeoff.requested', `Requested write-off ${code}: ${g.items.length} asset(s)`, { type: 'disposal', id, branchId: g.branchId });
    created.push({ id, code, branchName: g.branchName, assets: g.items.length, value: g.value });
  }
  return created;
}

interface WriteOffRow {
  id: string;
  disposal_code: string;
  asset_ids: string[];
  status: string;
  requested_by: string;
  branch_id: string;
}

export async function loadWriteOff(client: PoolClient, id: string): Promise<WriteOffRow> {
  const d = (
    await client.query<WriteOffRow>(
      `SELECT id, disposal_code, asset_ids, status::text, requested_by, branch_id FROM app.disposals WHERE id = $1 AND method = 'write_off' FOR UPDATE`,
      [id],
    )
  ).rows[0];
  if (!d) throw new AuditHttpError(404, 'Write-off request not found.');
  return d;
}

async function releaseCases(client: PoolClient, disposalId: string) {
  await client.query(`UPDATE app.missing_cases SET status = 'missing', disposal_id = NULL WHERE disposal_id = $1 AND status = 'write_off_requested'`, [disposalId]);
}

export async function decideWriteOff(client: PoolClient, actor: ActorContext, id: string, who: Approver, decision: 'approved' | 'rejected', comment: string | null) {
  const d = await loadWriteOff(client, id);
  if (d.status !== 'pending_approval') throw new AuditHttpError(409, `${d.disposal_code} is already ${d.status.replace(/_/g, ' ')}.`);
  if (decision === 'rejected' && !comment) throw new AuditHttpError(400, 'Give a comment when rejecting.');
  const res = await decideStep(client, 'write_off', id, d.branch_id, who, decision, comment);

  if (decision === 'rejected') {
    await client.query(`UPDATE app.disposals SET status = 'rejected' WHERE id = $1`, [id]);
    await releaseCases(client, id);
  } else if (res.final) {
    await elevated(client, async () => {
      await client.query(`UPDATE app.disposals SET status = 'completed', completed_at = now() WHERE id = $1`, [id]);
      await client.query(`UPDATE app.missing_cases SET status = 'written_off' WHERE disposal_id = $1 AND status = 'write_off_requested'`, [id]);
      await retireAssets(client, actor.userId, d.asset_ids, 'written_off', d.disposal_code);
      await client.query(`UPDATE app.assets SET status = 'disposed', disposed_at = now(), missing_since = NULL WHERE id = ANY($1::uuid[])`, [d.asset_ids]);
      await client.query(
        `INSERT INTO app.asset_history (company_id, asset_id, event_type, payload, actor_user_id, occurred_at)
         SELECT $1, x, 'written_off', jsonb_build_object('request', $2::text), $3, now() FROM unnest($4::uuid[]) x`,
        [actor.companyId, d.disposal_code, actor.userId, d.asset_ids],
      );
    });
  } else {
    const next = (await client.query<{ approver_role_id: string }>(`SELECT approver_role_id FROM app.approvals WHERE entity_type = 'write_off' AND entity_id = $1 AND decision = 'pending' ORDER BY step LIMIT 1`, [id])).rows[0];
    if (next) {
      await notify(client, actor.companyId, 'writeoff_requested', (await usersForRole(client, next.approver_role_id, d.branch_id)).filter((u) => u !== d.requested_by), `${d.disposal_code} needs your approval`, 'The previous step was approved.', { link: '/missing/write-offs', disposalId: id });
    }
  }
  if (res.final) {
    await notify(client, actor.companyId, 'writeoff_requested', [d.requested_by], `${d.disposal_code} was ${decision}`, comment ?? '', { link: '/missing/write-offs', disposalId: id });
  }
  await logMissing(client, actor, `writeoff.${decision}`, `${decision === 'approved' ? 'Approved' : 'Rejected'} step ${res.step} of ${d.disposal_code}${comment ? `: ${comment}` : ''}`, { type: 'disposal', id, branchId: d.branch_id });
  return { status: decision === 'rejected' ? 'rejected' : res.final ? 'completed' : 'pending_approval' };
}

/**
 * Closes everything still running on assets that leave the company: check-outs, service visits,
 * due dates and fixed watchlists. Used by write-offs and disposals.
 */
export async function retireAssets(client: PoolClient, actorUserId: string, assetIds: string[], method: 'written_off' | 'disposed', reference: string) {
  await elevated(client, async () => {
    // A disposal request still open for any of these assets can no longer happen as asked
    const stale = await client.query<{ id: string }>(
      `UPDATE app.disposals SET status = 'cancelled', closed_reason = $3, updated_by = $2
        WHERE method <> 'write_off' AND status IN ('pending_approval', 'approved') AND asset_ids && $1::uuid[]
        RETURNING id`,
      [assetIds, actorUserId, `Assets left the register on ${reference}`],
    );
    for (const row of stale.rows) await skipPending(client, 'disposal', row.id);
    await client.query(
      `UPDATE app.checkouts SET status = 'lost', checked_in_at = now(), checked_in_by = $2, close_method = $3, close_note = $4
        WHERE asset_id = ANY($1::uuid[]) AND checked_in_at IS NULL AND status <> 'lost'`,
      [assetIds, actorUserId, method, reference],
    );
    await client.query(`UPDATE app.maintenance_logs SET state = 'cancelled' WHERE asset_id = ANY($1::uuid[]) AND state = 'open'`, [assetIds]);
    await client.query(`DELETE FROM app.maintenance_due WHERE asset_id = ANY($1::uuid[])`, [assetIds]);
    await client.query(`UPDATE app.transfer_items SET is_open = false WHERE asset_id = ANY($1::uuid[]) AND is_open`, [assetIds]);
    await client.query(
      `UPDATE app.watchlists SET asset_ids = ARRAY(SELECT x FROM unnest(asset_ids) x WHERE NOT (x = ANY($1::uuid[]))) WHERE mode = 'assets' AND asset_ids && $1::uuid[]`,
      [assetIds],
    );
  });
}

export async function cancelWriteOff(client: PoolClient, actor: ActorContext, id: string) {
  const d = await loadWriteOff(client, id);
  if (d.status !== 'pending_approval') throw new AuditHttpError(409, `${d.disposal_code} is already ${d.status.replace(/_/g, ' ')}.`);
  if (d.requested_by !== actor.userId) throw new AuditHttpError(403, 'Only the person who made the request can cancel it.');
  await client.query(`UPDATE app.disposals SET status = 'cancelled' WHERE id = $1`, [id]);
  await skipPending(client, 'write_off', id);
  await releaseCases(client, id);
  await logMissing(client, actor, 'writeoff.cancelled', `Cancelled write-off ${d.disposal_code}`, { type: 'disposal', id, branchId: d.branch_id });
}
