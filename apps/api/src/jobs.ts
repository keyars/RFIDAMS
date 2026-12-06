import { readdir, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { pool, withAppApi, withTenantContext } from './db.js';
import { usersForRole } from './lib/approvals.js';
import { storedPath } from './lib/files.js';
import { notify } from './lib/missing-engine.js';
import { sendDueReminders } from './lib/maintenance.js';
import { getOperationsSettings } from './lib/operations-engine.js';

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
        await notify(client, c.id, 'device_offline', people, `${d.name} has not been seen for a day`, 'Check that it is charged and connected.', { deviceId: d.id });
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
