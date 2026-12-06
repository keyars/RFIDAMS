import type { PoolClient } from 'pg';
import { usersForRole } from './approvals.js';
import { emailConfigured } from './mailer.js';

export interface NotifyOptions {
  /** One alert per person per thing: a second call with the same key is skipped. */
  dedupeKey?: string;
  /** The person who caused the event; not told about their own action. */
  exceptUserId?: string | null;
  link?: string;
}

interface EventRow { module: string; required: boolean; handheld_ok: boolean; default_in_app: boolean; default_email: boolean; default_handheld: boolean }

/**
 * Tells people about an event, following Settings › Notifications and each person's own choices.
 * Runs inside the caller's transaction, so a rolled-back action leaves no notification.
 * Returns how many rows were written.
 */
export async function notify(
  client: PoolClient,
  companyId: string,
  eventKey: string,
  userIds: string[],
  title: string,
  body: string,
  payload: Record<string, unknown>,
  opts: NotifyOptions = {},
): Promise<number> {
  const event = (await client.query<EventRow>(`SELECT module, required, handheld_ok, default_in_app, default_email, default_handheld FROM app.notification_events WHERE key = $1`, [eventKey])).rows[0];
  const rule = (await client.query<{ email: boolean; in_app: boolean; handheld: boolean; recipient_role_ids: string[] }>(`SELECT email, in_app, handheld, recipient_role_ids FROM app.notification_rules WHERE event_key = $1`, [eventKey])).rows[0];
  // No rule row: the event's own defaults apply
  const wants = {
    in_app: rule ? rule.in_app : event?.default_in_app ?? true,
    email: rule ? rule.email : event?.default_email ?? false,
    handheld: rule ? rule.handheld : event?.default_handheld ?? false,
  };
  const branchId = typeof payload.branchId === 'string' ? payload.branchId : null;
  const more: string[] = [];
  for (const roleId of rule?.recipient_role_ids ?? []) more.push(...(await usersForRole(client, roleId, branchId)));
  let ids = Array.from(new Set([...userIds, ...more])).filter((u) => u && u !== opts.exceptUserId);
  if (ids.length === 0) return 0;

  const people = (
    await client.query<{ id: string; signs_in_on: string; has_email: boolean; p_in_app: boolean | null; p_email: boolean | null; p_handheld: boolean | null }>(
      `SELECT u.id, u.signs_in_on::text, (u.email IS NOT NULL) AS has_email, p.in_app AS p_in_app, p.email AS p_email, p.handheld AS p_handheld
         FROM app.users u LEFT JOIN app.notification_preferences p ON p.user_id = u.id AND p.event_key = $2
        WHERE u.id = ANY($1::uuid[]) AND u.status = 'active'`,
      [ids, eventKey],
    )
  ).rows;
  ids = people.map((p) => p.id);
  if (ids.length === 0) return 0;

  const link = opts.link ?? (typeof payload.link === 'string' ? payload.link : null);
  const area = event?.module ?? 'other';
  const mailOk = emailConfigured();
  let written = 0;
  const put = async (userId: string, channel: 'in_app' | 'email' | 'handheld') => {
    const r = await client.query(
      `INSERT INTO app.notifications (company_id, user_id, event_key, title, body, payload, channel, sent_at, dedupe_key, link, area)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::app.notification_channel, ${channel === 'in_app' ? 'now()' : 'NULL'}, $8, $9, $10)
       ON CONFLICT (user_id, channel, dedupe_key) WHERE dedupe_key IS NOT NULL DO NOTHING`,
      [companyId, userId, eventKey, title, body, JSON.stringify(payload), channel, opts.dedupeKey ?? null, link, area],
    );
    written += r.rowCount ?? 0;
  };
  for (const p of people) {
    // Required events cannot be muted in the app; email and handheld can always be turned off by the person
    if (wants.in_app && (event?.required || p.p_in_app !== false)) await put(p.id, 'in_app');
    if (wants.email && mailOk && p.has_email && p.p_email !== false) await put(p.id, 'email');
    if (wants.handheld && event?.handheld_ok && p.signs_in_on !== 'web' && p.p_handheld !== false) await put(p.id, 'handheld');
  }
  return written;
}
