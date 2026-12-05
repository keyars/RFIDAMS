import { pool, withTenantContext } from './db.js';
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
