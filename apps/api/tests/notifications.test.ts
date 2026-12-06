import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import nodemailer from 'nodemailer';
import { pool, withTenantContext } from '../src/db.js';
import { runEmailJob, runNotificationDailyJob } from '../src/jobs.js';
import { setMailTransport } from '../src/lib/mailer.js';
import { notify, type NotifyOptions } from '../src/lib/notify.js';
import { operationsContext, type OperationsContext } from './operations-helpers.js';

/** Runs against the live dev database. Everything it writes carries a stamp and is removed; every rule it changes is put back. */
describe('RFIDAMS Notifications API', () => {
  let t: OperationsContext;
  let omarId: string;
  let before: any;
  const stamp = randomUUID().slice(0, 8);
  const startedAt = new Date();
  const emails: string[] = [];
  const PASSWORD = `Quiet-River-${stamp}-Lamp-7421`;
  const ok = async (res: { statusCode: number; body: string; json: () => any }, status = 200) => {
    expect(res.statusCode, res.body.slice(0, 400)).toBe(status);
    return res.json();
  };
  const send = (method: 'PUT' | 'POST' | 'DELETE', url: string, payload?: object, cookie = t.sara) => t.app.inject({ method, url, headers: { cookie }, payload });
  const tell = (event: string, users: string[], opts: NotifyOptions = {}, payload: Record<string, unknown> = {}) =>
    withTenantContext({ companyId: t.companyId, scopeAll: true }, (c) => notify(c, t.companyId, event, users, `Test ${stamp}`, 'Body of the test', { stamp, link: '/dashboard', ...payload }, opts));
  const mine = async (cookie = t.sara) => (await ok(await t.get('/api/notifications?pageSize=50', cookie))).items.filter((i: any) => i.title === `Test ${stamp}`);
  const setRule = async (event: string, patch: Record<string, unknown>) => {
    const cur = (await ok(await t.get('/api/settings/notifications'))).events;
    const rules = cur.map((e: any) => ({ eventKey: e.key, email: e.email, inApp: e.inApp, handheld: e.handheld, recipientRoleIds: e.recipientRoleIds, ...(e.key === event ? patch : {}) }));
    await ok(await send('PUT', '/api/settings/notifications', { rules }));
  };

  async function member() {
    const email = `notify.test.${stamp}.${emails.length}@company.example`;
    emails.push(email);
    const role = (await pool.query(`SELECT id FROM app.roles WHERE name = 'Branch Manager'`)).rows[0].id;
    const dxb = t.lookups.branches.find((b: { code: string }) => b.code === 'DXB').id;
    const inv = await ok(await send('POST', '/api/invites', { fullName: `Notify Test ${emails.length}`, email, roleId: role, branchIds: [dxb], signsIn: 'web' }), 201);
    await ok(await t.app.inject({ method: 'POST', url: `/api/auth/invite/${inv.link.split('/').pop()}/accept`, payload: { password: PASSWORD } }));
    return { email, id: (await pool.query(`SELECT id FROM app.users WHERE email = $1`, [email])).rows[0].id as string };
  }

  beforeAll(async () => {
    t = await operationsContext();
    omarId = (await pool.query(`SELECT id FROM app.users WHERE email = 'omar.haddad@company.example'`)).rows[0].id;
    before = (await t.get('/api/settings/notifications')).json().events;
  }, 90_000);

  afterAll(async () => {
    setMailTransport(null);
    const rules = before.map((e: any) => ({ eventKey: e.key, email: e.email, inApp: e.inApp, handheld: e.handheld, recipientRoleIds: e.recipientRoleIds }));
    await send('PUT', '/api/settings/notifications', { rules });
    await pool.query(`DELETE FROM app.notification_preferences WHERE user_id = ANY($1::uuid[])`, [[t.userId, omarId]]);
    await pool.query(`DELETE FROM app.notifications WHERE payload->>'stamp' = $1 OR title = 'Test notification'`, [stamp]);
    await pool.query(`UPDATE app.users SET status = 'disabled', deactivated_reason = 'test cleanup' WHERE email = ANY($1::text[])`, [emails]);
    await pool.query(`UPDATE app.restore_requests SET status = 'rejected' WHERE created_at >= now() - interval '1 hour' AND status = 'requested' AND reason LIKE $1`, [`%${stamp}%`]);
    await t.close();
  }, 90_000);

  it('keeps every inbox private to its owner and agrees with the count', async () => {
    expect((await t.app.inject({ method: 'GET', url: '/api/notifications' })).statusCode).toBe(401);
    expect(await tell('report.ready', [t.userId], { dedupeKey: `a:${stamp}` }, { stamp })).toBe(1);
    await tell('report.ready', [t.userId], { dedupeKey: `b:${stamp}` });
    await tell('transfer_received', [omarId], { dedupeKey: `c:${stamp}` });

    const list = await ok(await t.get('/api/notifications?pageSize=50'));
    const summary = await ok(await t.get('/api/notifications/summary'));
    expect(summary.unread).toBe(list.unread);
    expect(summary.byArea.reports).toBeGreaterThanOrEqual(2);
    const [first, second] = await mine();
    expect(first.link).toBe('/dashboard');
    expect(first.area).toBe('reports');

    // Another person's notification is not theirs to read or clear
    const omars = (await mine(t.omar))[0];
    expect(omars.eventKey).toBe('transfer_received');
    for (const action of ['read', 'unread', 'clear']) expect((await send('POST', `/api/notifications/${omars.id}/${action}`, {})).statusCode).toBe(404);
    expect((await mine(t.omar)).length).toBe(1);
    expect((await mine()).every((i: any) => i.id !== omars.id)).toBe(true);

    await ok(await send('POST', `/api/notifications/${first.id}/read`, {}));
    expect((await mine()).find((i: any) => i.id === first.id).readAt).not.toBeNull();
    await ok(await send('POST', `/api/notifications/${first.id}/unread`, {}));
    expect((await mine()).find((i: any) => i.id === first.id).readAt).toBeNull();
    const unreadOnly = await ok(await t.get('/api/notifications?state=unread&pageSize=50'));
    expect(unreadOnly.items.every((i: any) => i.readAt === null)).toBe(true);
    expect((await ok(await t.get('/api/notifications?area=reports&pageSize=50'))).items.every((i: any) => i.area === 'reports')).toBe(true);

    await ok(await send('POST', `/api/notifications/${second.id}/clear`, {}));
    expect((await mine()).some((i: any) => i.id === second.id)).toBe(false);
    const done = await ok(await send('POST', '/api/notifications/read-all', { area: 'reports' }));
    expect(done.marked).toBeGreaterThanOrEqual(1);
    expect((await ok(await t.get('/api/notifications/summary'))).byArea.reports ?? 0).toBe(0);
  });

  it('writes one row for a repeated alert, even when two arrive together, and none when the action rolls back', async () => {
    const key = `dup:${stamp}`;
    const [a, b] = await Promise.all([tell('report.ready', [t.userId], { dedupeKey: key }), tell('report.ready', [t.userId], { dedupeKey: key })]);
    expect(a + b).toBe(1);
    expect(await tell('report.ready', [t.userId], { dedupeKey: key })).toBe(0);

    await expect(
      withTenantContext({ companyId: t.companyId, scopeAll: true }, async (c) => {
        await notify(c, t.companyId, 'report.ready', [t.userId], `Rolled back ${stamp}`, 'x', { stamp });
        throw new Error('the action failed');
      }),
    ).rejects.toThrow('the action failed');
    expect((await pool.query(`SELECT 1 FROM app.notifications WHERE title = $1`, [`Rolled back ${stamp}`])).rowCount).toBe(0);
  });

  it('follows the company rule, tells chosen roles, skips the cause and people who are not active', async () => {
    const m = await member();
    const count = async (id: string) => Number((await pool.query(`SELECT count(*) FROM app.notifications WHERE user_id = $1 AND title = $2 AND event_key = 'maintenance_due'`, [id, `Test ${stamp}`])).rows[0].count);

    await setRule('maintenance_due', { inApp: false });
    expect(await tell('maintenance_due', [t.userId, omarId])).toBe(0);
    await setRule('maintenance_due', { inApp: true });

    // The person who caused it is not told about it
    expect(await tell('maintenance_due', [t.userId, omarId], { exceptUserId: t.userId })).toBe(1);
    expect(await count(t.userId)).toBe(0);

    // A person not yet active, or deactivated, hears nothing
    await pool.query(`UPDATE app.users SET status = 'disabled' WHERE id = $1`, [m.id]);
    expect(await tell('maintenance_due', [m.id])).toBe(0);
    await pool.query(`UPDATE app.users SET status = 'active' WHERE id = $1`, [m.id]);

    // Roles chosen in Settings are told as well, limited to the branch when the event names one
    const bm = (await pool.query(`SELECT id FROM app.roles WHERE name = 'Branch Manager'`)).rows[0].id;
    const auh = t.lookups.branches.find((b: { code: string }) => b.code !== 'DXB').id;
    await setRule('maintenance_due', { recipientRoleIds: [bm] });
    const got = await withTenantContext({ companyId: t.companyId, scopeAll: true }, async (c) => {
      await notify(c, t.companyId, 'maintenance_due', [], `Roles ${stamp}`, 'x', { stamp, branchId: auh });
      return (await c.query(`SELECT user_id FROM app.notifications WHERE title = $1`, [`Roles ${stamp}`])).rows.map((r) => r.user_id);
    });
    expect(got).not.toContain(m.id); // a Dubai manager is not told about another branch
    expect(got).not.toContain(omarId);
    await setRule('maintenance_due', { recipientRoleIds: [] });
  });

  it('lets a person mute what they may, never what is required, and never turn on what the company has off', async () => {
    const prefs = await ok(await t.get('/api/notifications/preferences', t.omar));
    const ev = (k: string) => prefs.events.find((e: any) => e.key === k);
    expect(ev('writeoff_requested').required).toBe(true);
    expect(ev('report.ready').required).toBe(false);
    expect(ev('report.ready').mine).toEqual({ inApp: true, email: true, handheld: true });

    const bad = await send('PUT', '/api/notifications/preferences', { prefs: [{ eventKey: 'writeoff_requested', inApp: false, email: true, handheld: true }] }, t.omar);
    expect(bad.statusCode).toBe(400);
    expect((await send('PUT', '/api/notifications/preferences', { prefs: [{ eventKey: 'nope', inApp: true, email: true, handheld: true }] }, t.omar)).statusCode).toBe(400);

    await ok(await send('PUT', '/api/notifications/preferences', { prefs: [{ eventKey: 'report.ready', inApp: false, email: true, handheld: true }] }, t.omar));
    expect(await tell('report.ready', [omarId], { dedupeKey: `mute:${stamp}` })).toBe(0);
    // Changing a saved choice again (the update path) works, and turning it back on delivers
    await ok(await send('PUT', '/api/notifications/preferences', { prefs: [{ eventKey: 'report.ready', inApp: true, email: true, handheld: true }] }, t.omar));
    expect((await ok(await t.get('/api/notifications/preferences', t.omar))).events.find((e: any) => e.key === 'report.ready').mine.inApp).toBe(true);
    await ok(await send('PUT', '/api/notifications/preferences', { prefs: [{ eventKey: 'report.ready', inApp: false, email: true, handheld: true }] }, t.omar));
    expect(await tell('report.ready', [omarId], { dedupeKey: `mute2:${stamp}` })).toBe(0);
    // A required event still arrives even if a muting row exists
    await pool.query(`INSERT INTO app.notification_preferences (company_id, user_id, event_key, in_app, email, handheld) VALUES ($1, $2, 'transfer_requested', false, true, true) ON CONFLICT (user_id, event_key) DO UPDATE SET in_app = false`, [t.companyId, omarId]);
    expect(await tell('transfer_requested', [omarId], { dedupeKey: `req:${stamp}` })).toBe(1);
    // Someone else is not affected
    expect(await tell('report.ready', [t.userId], { dedupeKey: `other:${stamp}` })).toBe(1);
  });

  it('sends email only when a mail server exists, to the right person, and retries then gives up', async () => {
    // No server: nothing is queued and the page says so
    expect((await ok(await t.get('/api/settings/notifications'))).health.email.configured).toBe(false);
    await setRule('report.ready', { email: true });
    await tell('report.ready', [t.userId], { dedupeKey: `nomail:${stamp}` });
    expect((await pool.query(`SELECT 1 FROM app.notifications WHERE channel = 'email' AND payload->>'stamp' = $1`, [stamp])).rowCount).toBe(0);

    const sent: any[] = [];
    setMailTransport(nodemailer.createTransport({ jsonTransport: true }));
    const spy = nodemailer.createTransport({ jsonTransport: true });
    const real = spy.sendMail.bind(spy);
    (spy as any).sendMail = async (m: any) => { sent.push(m); return real(m); };
    setMailTransport(spy);

    expect(await tell('report.ready', [t.userId, omarId], { dedupeKey: `mail:${stamp}` })).toBe(3); // Omar muted this one in the app earlier, so: Sara in app and email, Omar email
    expect((await ok(await t.get('/api/settings/notifications'))).health.email.configured).toBe(true);
    const out = await runEmailJob();
    expect(out.failed).toBe(0);
    const mine_ = sent.filter((m) => m.text.includes('Body of the test'));
    const to = (await pool.query(`SELECT email FROM app.users WHERE id = ANY($1::uuid[])`, [[t.userId, omarId]])).rows.map((r) => r.email).sort();
    expect(mine_.map((m) => m.to).sort()).toEqual(to);
    expect(mine_[0].text).toContain('/dashboard');
    expect(mine_[0].text).not.toMatch(/stamp|payload/);
    // Sent once only
    sent.length = 0;
    await runEmailJob();
    expect(sent.filter((m) => m.text.includes('Body of the test'))).toHaveLength(0);

    // Failing server: tried again later, finally marked failed with the reason
    (spy as any).sendMail = async () => { throw new Error('connection refused'); };
    await tell('report.ready', [t.userId], { dedupeKey: `fail:${stamp}` });
    const row = async () => (await pool.query(`SELECT attempts, error, sent_at FROM app.notifications WHERE channel = 'email' AND dedupe_key = $1`, [`fail:${stamp}`])).rows[0];
    for (let i = 1; i <= 5; i++) {
      await pool.query(`UPDATE app.notifications SET last_attempt_at = now() - interval '3 hours' WHERE channel = 'email' AND dedupe_key = $1`, [`fail:${stamp}`]);
      await runEmailJob();
      const r = await row();
      expect(r.attempts).toBe(i);
      expect(r.sent_at).toBeNull();
      if (i < 5) expect(r.error).toBeNull();
    }
    expect((await row()).error).toContain('connection refused');
    await pool.query(`UPDATE app.notifications SET last_attempt_at = now() - interval '3 hours' WHERE dedupe_key = $1`, [`fail:${stamp}`]);
    await runEmailJob();
    expect((await row()).attempts).toBe(5); // no sixth try
    setMailTransport(null);
    await setRule('report.ready', { email: false });
  });

  it('offers handhelds only what suits them, hands each over once, and keeps it to its owner', async () => {
    const bad = (await ok(await t.get('/api/settings/notifications'))).events.map((e: any) => ({ eventKey: e.key, email: e.email, inApp: e.inApp, handheld: e.key === 'report.ready', recipientRoleIds: e.recipientRoleIds }));
    expect((await send('PUT', '/api/settings/notifications', { rules: bad })).statusCode).toBe(400);

    const site = await t.site('DXB');
    await setRule('audit_rejected', { handheld: true });
    expect(await tell('audit_rejected', [t.userId, omarId], { dedupeKey: `hh:${stamp}` })).toBeGreaterThanOrEqual(3); // in app for both, handheld for those who use one
    const first = (await ok(await t.hh(site.deviceId, '/api/handheld/notifications'))).items.filter((i: any) => i.title === `Test ${stamp}`);
    expect(first).toHaveLength(1);
    // Fetching alone does not consume them; confirming does
    expect((await ok(await t.hh(site.deviceId, '/api/handheld/notifications'))).items.filter((i: any) => i.title === `Test ${stamp}`)).toHaveLength(1);
    const ack = await ok(await t.hh(site.deviceId, '/api/handheld/notifications/ack', { ids: [first[0].id], read: true }));
    expect(ack.acknowledged).toBe(1);
    expect((await ok(await t.hh(site.deviceId, '/api/handheld/notifications'))).items.filter((i: any) => i.title === `Test ${stamp}`)).toHaveLength(0);
    // Someone else's id acknowledges nothing
    const other = (await pool.query(`SELECT id FROM app.notifications WHERE channel = 'handheld' AND user_id = $1 AND payload->>'stamp' = $2`, [omarId, stamp])).rows[0];
    if (other) expect((await ok(await t.hh(site.deviceId, '/api/handheld/notifications/ack', { ids: [other.id] }))).acknowledged).toBe(0);
    await setRule('audit_rejected', { handheld: false });
  });

  it('really sends a lock-out alert and a restore request alert', async () => {
    const m = await member();
    const s = (await t.get('/api/settings')).json();
    await send('PUT', '/api/settings/security', { ...s.security, web: { ...s.security.web, lockoutAttempts: 3 } });
    for (let i = 0; i < 3; i++) await t.app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: m.email, password: 'wrong-password-123' } });
    const alerts = (await ok(await t.get('/api/notifications?pageSize=50'))).items.filter((i: any) => i.eventKey === 'user_locked' && i.link === `/users/${m.id}`);
    expect(alerts).toHaveLength(1);
    expect(alerts[0].title).toContain('Notify Test');
    await pool.query(`UPDATE app.users SET status = 'active', failed_attempts = 0, locked_until = NULL WHERE id = $1`, [m.id]);
    const now = (await t.get('/api/settings')).json();
    await send('PUT', '/api/settings/security', { ...now.security, web: { ...now.security.web, lockoutAttempts: s.security.web.lockoutAttempts }, version: now.security.version });

    const r = await ok(await send('POST', '/api/restore-requests', { restoreTo: new Date(Date.now() - 3_600_000).toISOString(), reason: `Checking alerts ${stamp}` }), 201);
    const second = (await pool.query(`SELECT u.id FROM app.users u JOIN app.role_permissions p ON p.role_id = u.role_id AND p.permission_key = 'backup.restore' WHERE u.status = 'active' AND u.id <> $1`, [t.userId])).rows;
    if (second.length) {
      const n = (await pool.query(`SELECT count(*)::int AS n FROM app.notifications WHERE event_key = 'restore_requested' AND user_id = ANY($1::uuid[]) AND created_at > now() - interval '1 minute'`, [second.map((x) => x.id)])).rows[0].n;
      expect(n).toBeGreaterThanOrEqual(1);
    }
    await send('POST', `/api/restore-requests/${r.id}/cancel`, {});
  });

  it('sends overdue audit alerts once a day and removes old notifications', async () => {
    await pool.query(`INSERT INTO app.notifications (company_id, user_id, event_key, title, channel, sent_at, read_at, created_at, area, payload) VALUES
      ($1, $2, 'report.ready', $3, 'in_app', now(), now() - interval '100 days', now() - interval '101 days', 'reports', jsonb_build_object('stamp', $4::text)),
      ($1, $2, 'report.ready', $3, 'in_app', now(), now() - interval '2 days', now() - interval '3 days', 'reports', jsonb_build_object('stamp', $4::text)),
      ($1, $2, 'report.ready', $3, 'in_app', now(), NULL, now() - interval '13 months', 'reports', jsonb_build_object('stamp', $4::text))`, [t.companyId, t.userId, `Old ${stamp}`, stamp]);
    const first = await runNotificationDailyJob();
    expect(first.removed).toBeGreaterThanOrEqual(2);
    const left = (await pool.query(`SELECT read_at IS NOT NULL AS read FROM app.notifications WHERE title = $1`, [`Old ${stamp}`])).rows;
    expect(left).toHaveLength(1); // the recent one stays
    const again = await runNotificationDailyJob();
    expect(again.overdue).toBe(0); // the same tasks are not told twice on the same day
    const overdue = (await pool.query(`SELECT link, area FROM app.notifications WHERE event_key = 'audit_overdue' AND created_at > now() - interval '1 day' LIMIT 5`)).rows;
    for (const o of overdue) {
      expect(o.link).toBe('/audits/today');
      expect(o.area).toBe('audits');
    }
  });

  it('lists exactly the events the code sends, each with a link rule, and lets the administrator test', async () => {
    const src = path.resolve(import.meta.dirname, '../src');
    const files: string[] = [];
    const walk = (d: string) => readdirSync(d).forEach((f) => { const p = path.join(d, f); statSync(p).isDirectory() ? walk(p) : p.endsWith('.ts') && files.push(p); });
    walk(src);
    const sent = new Set<string>();
    for (const f of files) for (const m of readFileSync(f, 'utf8').matchAll(/\bnotify\(\s*\w+,\s*[\w.]+,\s*'([a-z_.]+)'/g)) sent.add(m[1]);
    const catalogue = new Set((await pool.query(`SELECT key FROM app.notification_events`)).rows.map((r) => r.key));
    expect([...sent].filter((k) => !catalogue.has(k))).toEqual([]);
    expect([...catalogue].filter((k) => !sent.has(k))).toEqual([]);

    // Everything this file's real actions created has a link
    const bad = await pool.query(`SELECT event_key FROM app.notifications WHERE channel = 'in_app' AND link IS NULL AND event_key <> 'settings_test' AND created_at >= $1 AND payload->>'stamp' IS NULL`, [startedAt]);
    expect(bad.rows).toEqual([]);

    expect((await send('POST', '/api/settings/notifications/test', {}, t.omar)).statusCode).toBe(403);
    const test = await ok(await send('POST', '/api/settings/notifications/test', {}));
    expect(test.inApp.ok).toBe(true);
    expect(test.email.ok).toBe(false);
    expect(test.email.message).toContain('not set up');
  });
});
