import { readdir, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { pool, withAppApi, withTenantContext } from './db.js';
import { usersForRole } from './lib/approvals.js';
import { storedPath } from './lib/files.js';
import { config } from './config.js';
import { noticeOverdueAudits } from './lib/event-notices.js';
import { emailConfigured, sendMail } from './lib/mailer.js';
import { runChainCheck } from './lib/activity-integrity.js';
import { notify } from './lib/notify.js';
import { sendDueReminders } from './lib/maintenance.js';
import { getOperationsSettings } from './lib/operations-engine.js';
import { loadCompany, view } from './lib/settings.js';

/** Sends due reminders for every company. Safe to run often: each record is reminded once per due date. */
export async function runReminderJob(): Promise<void> {
  const companies = (await pool.query<{ id: string }>(`SELECT id FROM app.companies`)).rows;
  for (const c of companies) {
    await withTenantContext({ companyId: c.id, scopeAll: true }, async (client) => {
      // Only one API process sends at a time
      const lock = (await client.query<{ ok: boolean }>(`SELECT pg_try_advisory_xact_lock(hashtext($1)) AS ok`, [`reminders:${c.id}`])).rows[0].ok;
      if (!lock) return;
      await sendDueReminders(client, c.id, (await getOperationsSettings(client)).dueSoonDays);
    });
  }
}

/** First run shortly after start, then hourly. */
export function startReminderJob(): void {
  const run = () => runReminderJob().catch((err) => console.error('Reminder job failed:', err.message));
  setTimeout(run, 30_000).unref();
  setInterval(run, 3_600_000).unref();
}

/** An APK that was checked but never published is removed after a day. */
async function removeAbandonedUploads(companyId: string): Promise<void> {
  const dir = storedPath(path.join(companyId, 'releases'));
  for (const name of await readdir(dir).catch(() => [] as string[])) {
    if (!name.startsWith('pending-')) continue;
    const file = path.join(dir, name);
    const age = await stat(file).then((s) => Date.now() - s.mtimeMs).catch(() => 0);
    if (age > 24 * 3_600_000) await rm(file, { force: true });
  }
}

/** A handheld silent for a day is reported once. Also clears used request markers and old uploads. */
export async function runDeviceJob(): Promise<void> {
  const companies = (await pool.query<{ id: string }>(`SELECT id FROM app.companies`)).rows;
  for (const c of companies) {
    await removeAbandonedUploads(c.id);
    await withTenantContext({ companyId: c.id, scopeAll: true }, async (client) => {
      await client.query(`DELETE FROM app.device_request_nonces WHERE created_at < now() - interval '15 minutes'`);
      await client.query(`UPDATE app.device_enrolment_codes SET status = 'expired' WHERE status = 'active' AND expires_at <= now()`);
      const silent = (
        await client.query<{ id: string; name: string; branch_id: string }>(
          `UPDATE app.devices SET offline_notified_at = now()
            WHERE status = 'active' AND offline_notified_at IS NULL AND last_seen_at < now() - interval '24 hours'
            RETURNING id, name, branch_id`,
        )
      ).rows;
      if (silent.length === 0) return;
      const roles = (await client.query<{ role_id: string }>(`SELECT role_id FROM app.role_permissions WHERE permission_key = 'device.manage'`)).rows;
      for (const d of silent) {
        const people: string[] = [];
        for (const r of roles) people.push(...(await usersForRole(client, r.role_id, d.branch_id)));
        await notify(client, c.id, 'device_offline', people, `${d.name} has not been seen for a day`, 'Check that it is charged and connected.', { deviceId: d.id, link: `/devices/handhelds/${d.id}`, branchId: d.branch_id }, { dedupeKey: `device_offline:${d.id}:${new Date().toISOString().slice(0, 10)}` });
      }
    });
  }
}

export function startDeviceJobs(): void {
  const devices = () => runDeviceJob().catch((err) => console.error('Handheld job failed:', err.message));
  const partitions = () => withAppApi((c) => c.query(`SELECT app.maintain_partitions()`)).catch((err) => console.error('Partition job failed:', err.message));
  setTimeout(() => void Promise.all([devices(), partitions()]), 45_000).unref();
  setInterval(devices, 5 * 60_000).unref();
  setInterval(partitions, 24 * 3_600_000).unref();
}

/** Applies the company's retention settings: old export files, and old months of big tables move to the archive schema. */
export async function runRetentionJob(): Promise<{ exports: number; partitions: number }> {
  const companies = (await pool.query<{ id: string }>(`SELECT id FROM app.companies`)).rows;
  let exports = 0;
  let partitions = 0;
  const limits: number[][] = [];
  for (const c of companies) {
    await withTenantContext({ companyId: c.id, scopeAll: true }, async (client) => {
      const lock = (await client.query<{ ok: boolean }>(`SELECT pg_try_advisory_xact_lock(hashtext($1)) AS ok`, [`retention:${c.id}`])).rows[0].ok;
      if (!lock) return;
      const r = view(await loadCompany(client)).retention;
      limits.push([r.scanReadsMonths, r.activityLogMonths]);
      const old = (
        await client.query<{ id: string; file_id: string; object_key: string }>(
          `SELECT e.id, e.file_id, f.object_key FROM app.exports e JOIN app.files f ON f.id = e.file_id WHERE e.created_at < now() - make_interval(days => $1) LIMIT 500`,
          [r.exportsDays],
        )
      ).rows;
      for (const e of old) {
        await rm(storedPath(e.object_key), { force: true });
        await client.query(`UPDATE app.exports SET status = 'expired', file_id = NULL WHERE id = $1`, [e.id]);
        await client.query(`DELETE FROM app.files WHERE id = $1`, [e.file_id]).catch(() => {});
        exports++;
      }
    });
  }
  // Partitions hold every company's rows, so only what is past the shortest limit of all companies moves
  if (limits.length > 0) {
    const scan = Math.min(...limits.map((l) => l[0]));
    const activity = Math.min(...limits.map((l) => l[1]));
    partitions = (await withAppApi((c) => c.query<{ n: number }>(`SELECT app.apply_retention($1, $2, 3) AS n`, [scan, activity]))).rows[0].n;
  }
  return { exports, partitions };
}

export function startRetentionJob(): void {
  const run = () => runRetentionJob().catch((err) => console.error('Retention job failed:', err.message));
  setTimeout(run, 90_000).unref();
  setInterval(run, 24 * 3_600_000).unref();
}

/** Sends waiting email notifications, a batch at a time. Failed ones are tried again after 1, 5, 30 and 120 minutes, then marked failed. */
export async function runEmailJob(): Promise<{ sent: number; failed: number }> {
  if (!emailConfigured()) return { sent: 0, failed: 0 };
  return withAppApi(async (c) => {
    // Only one process sends at a time
    if (!(await c.query<{ ok: boolean }>(`SELECT pg_try_advisory_xact_lock(hashtext('notification-email')) AS ok`)).rows[0].ok) return { sent: 0, failed: 0 };
    const rows = (await c.query<{ id: string; title: string; body: string | null; link: string | null; email: string }>(`SELECT * FROM app.waiting_email(25)`)).rows;
    let sent = 0;
    let failed = 0;
    for (const r of rows) {
      const text = [r.title, r.body, r.link ? `Open: ${config.webOrigin}${r.link}` : null, 'You get this because of your notification settings in RFIDAMS.'].filter(Boolean).join('\n\n');
      try {
        await sendMail(r.email, r.title, text);
        await c.query(`SELECT app.mark_email($1, true, NULL)`, [r.id]);
        sent++;
      } catch (e) {
        await c.query(`SELECT app.mark_email($1, false, $2)`, [r.id, (e as Error).message]);
        failed++;
      }
    }
    return { sent, failed };
  });
}

/** Once a day: tell people about overdue audits, and remove old notifications. */
export async function runNotificationDailyJob(): Promise<{ overdue: number; removed: number }> {
  const companies = (await pool.query<{ id: string }>(`SELECT id FROM app.companies`)).rows;
  let overdue = 0;
  for (const c of companies) {
    overdue += await withTenantContext({ companyId: c.id, scopeAll: true }, async (client) => {
      const lock = (await client.query<{ ok: boolean }>(`SELECT pg_try_advisory_xact_lock(hashtext($1)) AS ok`, [`audit-overdue:${c.id}`])).rows[0].ok;
      return lock ? noticeOverdueAudits(client, c.id) : 0;
    });
  }
  const removed = (await withAppApi((c) => c.query<{ n: number }>(`SELECT app.clean_notifications() AS n`))).rows[0].n;
  return { overdue, removed };
}

export function startNotificationJobs(): void {
  const mail = () => runEmailJob().catch((err) => console.error('Email job failed:', err.message));
  const daily = () => runNotificationDailyJob().catch((err) => console.error('Notification job failed:', err.message));
  setInterval(mail, 60_000).unref();
  setTimeout(daily, 120_000).unref();
  setInterval(daily, 24 * 3_600_000).unref();
}

/** Checks every company's activity log: new entries each night, everything still held once a week. */
export async function runActivityChainJob(forceFull = false): Promise<{ checked: number; problems: number }> {
  const companies = (await pool.query<{ id: string }>(`SELECT id FROM app.companies`)).rows;
  let checked = 0;
  let problems = 0;
  for (const c of companies) {
    await withTenantContext({ companyId: c.id, scopeAll: true }, async (client) => {
      if (!(await client.query<{ ok: boolean }>(`SELECT pg_try_advisory_xact_lock(hashtext($1)) AS ok`, [`activity-chain:${c.id}`])).rows[0].ok) return;
      const lastFull = (await client.query<{ at: Date | null }>(`SELECT max(checked_at) AS at FROM app.activity_log_checks WHERE kind = 'weekly_full'`)).rows[0].at;
      const full = forceFull || !lastFull || Date.now() - new Date(lastFull).getTime() > 7 * 24 * 3_600_000;
      const r = await runChainCheck(client, c.id, full ? 'weekly_full' : 'nightly', full);
      checked++;
      if (!r.ok) problems++;
    });
  }
  return { checked, problems };
}

export function startActivityJobs(): void {
  const run = () => runActivityChainJob().catch((err) => console.error('Activity log check failed:', err.message));
  setTimeout(run, 5 * 60_000).unref();
  setInterval(run, 24 * 3_600_000).unref();
}
