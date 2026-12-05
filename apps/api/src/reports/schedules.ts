import type { PoolClient } from 'pg';
import { z } from 'zod';
import { pool, withTenantContext } from '../db.js';
import { AuditHttpError } from '../lib/audit-engine.js';
import { loadUserContext, type AuthSessionContext } from '../middleware/auth.js';
import { buildContext } from './engine.js';
import { createExport } from './exports.js';
import { catalogue, has, logReport, publicFilters, requireReport } from './service.js';

/** Saved reports and their schedules. Each recipient gets a file built with their own access. */

export const savedBodySchema = z.object({
  name: z.string().trim().min(1, 'Give the saved report a name.').max(120),
  reportKey: z.string().max(60),
  filters: z.record(z.string().max(40), z.string().max(100)).default({}),
  sharedRoleIds: z.array(z.string().uuid()).max(30).default([]),
});

export const scheduleBodySchema = z.object({
  frequency: z.enum(['daily', 'weekly', 'monthly', 'quarterly']),
  time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Choose a time.'),
  dayOfWeek: z.number().int().min(1).max(7).nullish(),
  format: z.enum(['csv', 'xlsx', 'pdf']),
  period: z.enum(['saved', 'yesterday', 'last_week', 'last_month', 'last_quarter', 'month_to_date']),
  userIds: z.array(z.string().uuid()).max(100).default([]),
  roleIds: z.array(z.string().uuid()).max(30).default([]),
  paused: z.boolean().default(false),
});

// ---------------------------------------------------------------------------
// Next run
// ---------------------------------------------------------------------------
const iso = (d: Date) => d.toISOString().slice(0, 10);
const workingDay = (d: Date) => d.getUTCDay() >= 1 && d.getUTCDay() <= 5;
function firstWorkingDay(year: number, month: number) {
  const d = new Date(Date.UTC(year, month, 1));
  while (!workingDay(d)) d.setUTCDate(d.getUTCDate() + 1);
  return d;
}

/** The next local date this schedule runs on, strictly after (`today`, `now`). */
export function nextRunDate(frequency: string, dayOfWeek: number | null, time: string, today: string, now: string): string {
  const [y, m, d] = today.split('-').map(Number);
  const later = (date: Date) => iso(date) > today || (iso(date) === today && time > now);
  for (let i = 0; i < 800; i++) {
    let date: Date;
    if (frequency === 'daily') date = new Date(Date.UTC(y, m - 1, d + i));
    else if (frequency === 'weekly') {
      date = new Date(Date.UTC(y, m - 1, d + i));
      if (((date.getUTCDay() + 6) % 7) + 1 !== (dayOfWeek ?? 1)) continue;
    } else if (frequency === 'monthly') date = firstWorkingDay(y, m - 1 + i);
    else date = firstWorkingDay(y, Math.floor((m - 1) / 3) * 3 + i * 3);
    if (later(date)) return iso(date);
  }
  throw new Error('No next run date');
}

async function nextRunAt(client: PoolClient, companyId: string, frequency: string, dayOfWeek: number | null, time: string): Promise<Date> {
  const co = (await client.query<{ tz: string; today: string; now: string }>(`SELECT time_zone AS tz, to_char(now() AT TIME ZONE time_zone, 'YYYY-MM-DD') AS today, to_char(now() AT TIME ZONE time_zone, 'HH24:MI') AS now FROM app.companies WHERE id = $1`, [companyId])).rows[0];
  const date = nextRunDate(frequency, dayOfWeek, time, co.today, co.now);
  return (await client.query<{ at: Date }>(`SELECT ($1::date + $2::time) AT TIME ZONE $3 AS at`, [date, time, co.tz])).rows[0].at;
}

// ---------------------------------------------------------------------------
// Saved reports
// ---------------------------------------------------------------------------
export async function listSaved(client: PoolClient, auth: AuthSessionContext) {
  const allowed = new Map((await catalogue(client, auth)).map((r) => [r.key, r.title]));
  const rows = (
    await client.query<Record<string, unknown>>(
      `SELECT s.id, s.report_key AS "reportKey", s.name, s.filters, s.owner_user_id AS "ownerId", u.full_name AS owner, s.shared_with_role_ids AS "sharedRoleIds",
              r.frequency, to_char(r.send_time, 'HH24:MI') AS time, r.day_of_week AS "dayOfWeek", r.format, r.period, r.is_paused AS paused,
              r.recipient_user_ids AS "userIds", r.recipient_role_ids AS "roleIds", r.last_sent_at AS "lastSentAt", r.next_run_at AS "nextRunAt", r.last_error AS "lastError",
              (SELECT string_agg(x.name, ', ' ORDER BY x.kind, x.name) FROM (
                 SELECT 0 AS kind, name FROM app.roles WHERE id = ANY(r.recipient_role_ids)
                 UNION ALL SELECT 1, full_name FROM app.users WHERE id = ANY(r.recipient_user_ids)) x) AS "sentTo"
         FROM app.saved_reports s
         JOIN app.users u ON u.id = s.owner_user_id
         LEFT JOIN app.report_schedules r ON r.saved_report_id = s.id
        WHERE s.owner_user_id = $1 OR $2 = ANY(s.shared_with_role_ids)
        ORDER BY s.name`,
      [auth.userId, auth.roleId],
    )
  ).rows;
  return rows
    .filter((r) => allowed.has(r.reportKey as string))
    .map((r) => {
      const mine = r.ownerId === auth.userId;
      // Who receives a schedule is shown to its owner only
      return { ...r, reportTitle: allowed.get(r.reportKey as string), mine, ...(mine ? {} : { userIds: [], roleIds: [], sentTo: null, lastError: null }) };
    });
}

async function checkedFilters(client: PoolClient, auth: AuthSessionContext, reportKey: string, filters: Record<string, string>) {
  const { def, info } = await requireReport(client, auth, reportKey);
  const ctx = await buildContext(client, auth, def, filters);
  return { info, filters: { ...publicFilters(ctx), ...(filters.subject && def.detail ? { subject: filters.subject } : {}) } };
}

async function ownSaved(client: PoolClient, auth: AuthSessionContext, id: string) {
  const row = (await client.query<{ id: string; name: string; report_key: string }>(`SELECT id, name, report_key FROM app.saved_reports WHERE id = $1 AND owner_user_id = $2`, [id, auth.userId])).rows[0];
  if (!row) throw new AuditHttpError(404, 'Saved report not found.');
  return row;
}

async function companyIds(client: PoolClient, auth: AuthSessionContext, table: 'users' | 'roles', ids: string[]) {
  if (ids.length === 0) return [];
  const found = (await client.query<{ id: string }>(`SELECT id FROM app.${table} WHERE company_id = $1 AND id = ANY($2::uuid[])`, [auth.companyId, ids])).rows.map((r) => r.id);
  if (found.length !== new Set(ids).size) throw new AuditHttpError(400, 'One of the chosen users or roles no longer exists.');
  return found;
}

export async function createSaved(client: PoolClient, auth: AuthSessionContext, ip: string | null, body: z.output<typeof savedBodySchema>) {
  const { filters } = await checkedFilters(client, auth, body.reportKey, body.filters);
  const roles = await companyIds(client, auth, 'roles', body.sharedRoleIds);
  const count = (await client.query<{ n: number }>(`SELECT count(*)::int AS n FROM app.saved_reports WHERE owner_user_id = $1`, [auth.userId])).rows[0].n;
  if (count >= 200) throw new AuditHttpError(409, 'You have reached the limit of 200 saved reports. Delete one first.');
  const id = (
    await client.query<{ id: string }>(
      `INSERT INTO app.saved_reports (company_id, report_key, name, filters, owner_user_id, shared_with_role_ids, created_by, updated_by)
       VALUES ($1, $2, $3, $4::jsonb, $5, $6::uuid[], $5, $5) RETURNING id`,
      [auth.companyId, body.reportKey, body.name, JSON.stringify(filters), auth.userId, roles],
    )
  ).rows[0].id;
  await logReport(client, auth, ip, 'report.view_saved', `Saved report view "${body.name}"`, { id });
  return { id };
}

export async function updateSaved(client: PoolClient, auth: AuthSessionContext, ip: string | null, id: string, body: Partial<z.output<typeof savedBodySchema>>) {
  const row = await ownSaved(client, auth, id);
  const filters = body.filters ? (await checkedFilters(client, auth, row.report_key, body.filters)).filters : null;
  const roles = body.sharedRoleIds ? await companyIds(client, auth, 'roles', body.sharedRoleIds) : null;
  await client.query(
    `UPDATE app.saved_reports SET name = COALESCE($2, name), filters = COALESCE($3::jsonb, filters), shared_with_role_ids = COALESCE($4::uuid[], shared_with_role_ids), updated_by = $5 WHERE id = $1`,
    [id, body.name ?? null, filters ? JSON.stringify(filters) : null, roles, auth.userId],
  );
  await logReport(client, auth, ip, 'report.view_updated', `Updated saved report "${body.name ?? row.name}"`, { id });
}

export async function deleteSaved(client: PoolClient, auth: AuthSessionContext, ip: string | null, id: string) {
  const row = await ownSaved(client, auth, id);
  await client.query(`DELETE FROM app.report_schedules WHERE saved_report_id = $1`, [id]);
  await client.query(`DELETE FROM app.saved_reports WHERE id = $1`, [id]);
  await logReport(client, auth, ip, 'report.view_deleted', `Deleted saved report "${row.name}"`, { id });
}

export async function saveSchedule(client: PoolClient, auth: AuthSessionContext, ip: string | null, id: string, body: z.output<typeof scheduleBodySchema>) {
  if (!has(auth, 'report.schedule')) throw new AuditHttpError(403, 'You do not have permission to schedule reports.');
  const row = await ownSaved(client, auth, id);
  const { info } = await requireReport(client, auth, row.report_key);
  if (info.view_type === 'detail') throw new AuditHttpError(400, 'A report about one record cannot be scheduled.');
  const users = await companyIds(client, auth, 'users', body.userIds);
  const roles = await companyIds(client, auth, 'roles', body.roleIds);
  if (users.length + roles.length === 0) throw new AuditHttpError(400, 'Add at least one user or role.');
  const next = await nextRunAt(client, auth.companyId, body.frequency, body.dayOfWeek ?? null, body.time);
  await client.query(
    `INSERT INTO app.report_schedules (company_id, saved_report_id, frequency, send_time, day_of_week, format, period, recipient_user_ids, recipient_role_ids, is_paused, next_run_at, created_by, updated_by)
     VALUES ($1, $2, $3::app.schedule_frequency, $4::time, $5, $6::app.export_format, $7, $8::uuid[], $9::uuid[], $10, $11, $12, $12)
     ON CONFLICT (saved_report_id) DO UPDATE SET frequency = EXCLUDED.frequency, send_time = EXCLUDED.send_time, day_of_week = EXCLUDED.day_of_week, format = EXCLUDED.format,
       period = EXCLUDED.period, recipient_user_ids = EXCLUDED.recipient_user_ids, recipient_role_ids = EXCLUDED.recipient_role_ids, is_paused = EXCLUDED.is_paused,
       next_run_at = EXCLUDED.next_run_at, last_error = NULL, updated_by = EXCLUDED.updated_by`,
    [auth.companyId, id, body.frequency, body.time, body.frequency === 'weekly' ? (body.dayOfWeek ?? 1) : null, body.format, body.period, users, roles, body.paused, next, auth.userId],
  );
  await logReport(client, auth, ip, 'report.schedule_saved', `Saved ${body.frequency} schedule for "${row.name}"${body.paused ? ' (paused)' : ''}`, { id });
  return { nextRunAt: next };
}

export async function deleteSchedule(client: PoolClient, auth: AuthSessionContext, ip: string | null, id: string) {
  if (!has(auth, 'report.schedule')) throw new AuditHttpError(403, 'You do not have permission to schedule reports.');
  const row = await ownSaved(client, auth, id);
  await client.query(`DELETE FROM app.report_schedules WHERE saved_report_id = $1`, [id]);
  await logReport(client, auth, ip, 'report.schedule_removed', `Removed the schedule for "${row.name}"`, { id });
}

export async function recipientChoices(client: PoolClient, auth: AuthSessionContext) {
  const roles = (await client.query(`SELECT id, name FROM app.roles WHERE company_id = $1 ORDER BY name`, [auth.companyId])).rows;
  const users = (await client.query(`SELECT id, full_name AS name FROM app.users WHERE company_id = $1 AND status = 'active' AND signs_in_on <> 'handheld' ORDER BY full_name LIMIT 500`, [auth.companyId])).rows;
  return { roles, users };
}

// ---------------------------------------------------------------------------
// Running due schedules
// ---------------------------------------------------------------------------
interface Due {
  id: string;
  saved_report_id: string;
  frequency: string;
  time: string;
  day_of_week: number | null;
  format: 'csv' | 'xlsx' | 'pdf';
  period: string;
  recipient_user_ids: string[];
  recipient_role_ids: string[];
  report_key: string;
  name: string;
  filters: Record<string, string>;
}

/** Sends every due schedule once. The next run time is moved first, so a second process cannot send it again. */
export async function runDueSchedules(): Promise<number> {
  let sent = 0;
  for (const { id: companyId } of (await pool.query<{ id: string }>(`SELECT id FROM app.companies`)).rows) {
    const due = await withTenantContext({ companyId, scopeAll: true }, async (client) => {
      const rows = (
        await client.query<Due>(
          `SELECT r.id, r.saved_report_id, r.frequency, to_char(r.send_time, 'HH24:MI') AS time, r.day_of_week, r.format, r.period,
                  r.recipient_user_ids, r.recipient_role_ids, s.report_key, s.name, s.filters
             FROM app.report_schedules r JOIN app.saved_reports s ON s.id = r.saved_report_id
            WHERE NOT r.is_paused AND r.next_run_at <= now()
            FOR UPDATE OF r SKIP LOCKED`,
        )
      ).rows;
      for (const row of rows) {
        const next = await nextRunAt(client, companyId, row.frequency, row.day_of_week, row.time);
        await client.query(`UPDATE app.report_schedules SET next_run_at = $2 WHERE id = $1`, [row.id, next]);
      }
      return rows;
    });

    for (const schedule of due) {
      const recipients = await withTenantContext({ companyId, scopeAll: true }, async (client) =>
        (
          await client.query<{ id: string; full_name: string }>(
            `SELECT id, full_name FROM app.users WHERE status = 'active' AND (id = ANY($1::uuid[]) OR role_id = ANY($2::uuid[])) ORDER BY full_name LIMIT 200`,
            [schedule.recipient_user_ids, schedule.recipient_role_ids],
          )
        ).rows,
      );
      const skipped: string[] = [];
      for (const person of recipients) {
        const auth = await loadUserContext(companyId, person.id);
        if (!auth) continue;
        try {
          const filters = { ...schedule.filters, ...(schedule.period !== 'saved' ? { period: schedule.period } : {}) };
          await createExport(auth, null, schedule.report_key, { format: schedule.format, filters, includeChart: true, includeRows: false }, { savedReportId: schedule.saved_report_id, background: true });
          sent++;
        } catch (err) {
          if (!(err instanceof AuditHttpError)) console.error('Scheduled report failed:', (err as Error).message);
          skipped.push(`${person.full_name}: ${err instanceof AuditHttpError ? err.message : 'could not be built'}`);
        }
      }
      await withTenantContext({ companyId, scopeAll: true }, (client) =>
        client.query(`UPDATE app.report_schedules SET last_sent_at = CASE WHEN $2 THEN now() ELSE last_sent_at END, last_error = $3 WHERE id = $1`, [
          schedule.id,
          recipients.length > skipped.length,
          skipped.length ? `Not sent to ${skipped.join('; ')}`.slice(0, 1000) : recipients.length ? null : 'No active recipients.',
        ]),
      );
    }
  }
  return sent;
}

export function startScheduler(): void {
  const run = () => runDueSchedules().catch((err) => console.error('Report scheduler failed:', err.message));
  setTimeout(run, 20_000).unref();
  setInterval(run, 60_000).unref();
}
