import type { PoolClient } from 'pg';
import type { AuthSessionContext } from '../middleware/auth.js';

/**
 * The activity log: plain-words labels, links to records, hidden values, who may see what,
 * and one writer for new entries. The database also hides sensitive values and fills a missing
 * branch on every insert (migration 0044), so entries written by older code are covered too.
 */

export const MODULE_LABELS: Record<string, string> = {
  assets: 'Assets', audits: 'Audits', dashboard: 'Dashboard', devices: 'Devices', locations: 'Locations', masters: 'Masters', missing: 'Missing',
  operations: 'Operations', reports: 'Reports', settings: 'Settings', tags: 'Tags', users: 'Users and roles', activity: 'Activity log',
};

export const CATEGORY_LABELS: Record<string, string> = { data: 'Data change', security: 'Security', export: 'Export', sign_in: 'Sign-in', device: 'Handheld', settings: 'Setting' };

/** Plain-words names for the action codes. Anything not listed is made readable from the code. */
const ACTIONS: Record<string, string> = {
  'asset.create': 'Asset added', 'asset.update': 'Asset edited', 'asset.soft_delete': 'Asset deleted', 'asset.recover': 'Asset recovered', 'asset.import': 'Assets imported', 'asset.import_revert': 'Asset import undone', 'asset.export': 'Assets exported', 'asset.moved': 'Asset moved',
  'audit_plan.created': 'Audit plan created', 'audit_plan.end': 'Audit plan ended', 'audit_plan.generate': 'Audit tasks generated', 'audit_plan.pause': 'Audit plan paused', 'audit_plan.resume': 'Audit plan resumed',
  'audit_task.assigned': 'Audit task assigned', 'audit_task.re_audit': 'Re-audit planned', 'audit.approved': 'Audit approved', 'audit.rejected': 'Audit sent back', 'audit.started': 'Audit started', 'audit.submitted': 'Audit submitted', 'audit.exported': 'Audit exported',
  'export.dashboard': 'Dashboard exported',
  'branch.create': 'Branch added', 'location.create': 'Location added', 'location.update': 'Location edited', 'location.move': 'Location moved', 'location.deactivate': 'Location switched off', 'location.reactivate': 'Location switched on', 'location.import': 'Locations imported', 'location.import_revert': 'Location import undone', 'location.levels_update': 'Location levels changed', 'location.export': 'Locations exported', 'location.tag_replace': 'Location tag replaced', 'location.tag_zpl': 'Location labels exported',
  'missing.exported': 'Missing list exported', 'missing.reaudit_planned': 'Re-audit planned', 'missing.recovered': 'Asset recovered', 'missing.written_off_seen': 'Written-off asset seen', 'watchlist.created': 'Watchlist created', 'watchlist.stopped': 'Watchlist stopped',
  'writeoff.requested': 'Write-off requested', 'writeoff.approved': 'Write-off approved', 'writeoff.rejected': 'Write-off rejected', 'writeoff.cancelled': 'Write-off cancelled', 'settings.missing_rules': 'Missing rules changed',
  'checkout.created': 'Check-out made', 'checkout.returned': 'Check-in made', 'checkout.extended': 'Check-out extended', 'checkout.reminded': 'Check-out reminder sent', 'checkout.closed_without_scan': 'Check-out closed without a scan', 'clearance.reminded': 'Clearance reminder sent', 'clearance.signed_off': 'Clearance signed off',
  'disposal.requested': 'Disposal requested', 'disposal.approved': 'Disposal approved', 'disposal.rejected': 'Disposal rejected', 'disposal.cancelled': 'Disposal cancelled', 'disposal.collection_planned': 'Disposal collection planned', 'disposal.completed': 'Disposal completed',
  'maintenance.cancelled': 'Maintenance cancelled', 'maintenance.contract_created': 'Service contract added', 'maintenance.contract_updated': 'Service contract changed', 'maintenance.recorded': 'Maintenance recorded', 'maintenance.schedule_created': 'Maintenance schedule created', 'maintenance.schedule_stopped': 'Maintenance schedule stopped', 'maintenance.sent': 'Asset sent for service', 'operations.exported': 'Operations exported', 'settings.operations_rules': 'Operations rules changed',
  'transfer.requested': 'Transfer requested', 'transfer.approved': 'Transfer approved', 'transfer.rejected': 'Transfer rejected', 'transfer.cancelled': 'Transfer cancelled', 'transfer.dispatched': 'Transfer sent', 'transfer.received': 'Transfer received', 'transfer.discrepancy_resolved': 'Transfer difference resolved',
  'report.downloaded': 'Report downloaded', 'report.export_requested': 'Report export requested', 'report.export_deleted': 'Report export deleted', 'report.opened': 'Report opened', 'report.printed': 'Report printed', 'report.schedule_removed': 'Report schedule removed', 'report.schedule_saved': 'Report schedule saved', 'report.view_deleted': 'Saved report view deleted', 'report.view_saved': 'Report view saved', 'report.view_updated': 'Report view changed',
  'api_key.created': 'API key created', 'api_key.revoked': 'API key revoked', 'company.seeded': 'Company set up', 'webhook.created': 'Webhook created', 'webhook.deleted': 'Webhook deleted',
  'settings.audit_rules': 'Audit rules changed', 'settings.company_details': 'Company details changed', 'settings.data': 'Data settings changed', 'settings.integrations': 'Integration settings changed', 'settings.notifications': 'Notification rules changed', 'settings.numbering': 'ID numbering changed', 'settings.restore': 'Restore request', 'settings.retention': 'Retention changed', 'settings.security': 'Security settings changed',
  'print_batch.created': 'Label batch created', 'print_batch.downloaded': 'Label batch downloaded', 'print_batch.labels_voided': 'Labels voided', 'print_batch.reprinted': 'Labels reprinted', 'tag.bound': 'Tag attached', 'tag.replaced': 'Tag replaced', 'tagging_job.created': 'Tagging job created', 'zpl_template.version_saved': 'Label template saved',
  'invite.accepted': 'Invite accepted', 'invite.created': 'Invite sent', 'invite.resent': 'Invite sent again', 'invite.revoked': 'Invite cancelled', 'role.created': 'Role created', 'role.deleted': 'Role deleted', 'role.updated': 'Role changed', 'session.revoked_reuse': 'Session ended (stolen sign-in suspected)',
  'user.created': 'User added', 'user.deactivated': 'User switched off', 'user.locked': 'User locked out', 'user.mfa_enrolled': 'Two-step sign-in set up', 'user.password_reset': 'Password reset', 'user.password_reset_requested': 'Password reset requested', 'user.pin_changed': 'Handheld PIN changed', 'user.pin_reset': 'Handheld PIN reset', 'user.reactivated': 'User switched on', 'user.reset_link_created': 'Reset link made', 'user.sign_in': 'Signed in', 'user.sign_in_failed': 'Sign-in failed', 'user.sign_out': 'Signed out', 'user.unlocked': 'User unlocked', 'user.updated': 'User changed',
  'app_updated': 'Handheld app updated', approved: 'Handheld approved', code_cancelled: 'Enrolment code cancelled', code_created: 'Enrolment code made', disabled: 'Handheld switched off', edited: 'Handheld edited', enabled: 'Handheld switched on', enrolled: 'Handheld enrolled', install_failed: 'Handheld update failed', minimum_version: 'Minimum app version set', profile_created: 'Handheld profile created', rejected: 'Handheld rejected',
  release_expand: 'App release widened', release_pause: 'App release paused', release_published: 'App release published', release_resume: 'App release resumed', release_withdraw: 'App release withdrawn', settings_changed: 'Handheld settings changed', signed_in: 'Handheld signed in', signed_out: 'Handheld signed out', signing_key: 'Handheld key changed', wipe_approved: 'Wipe approved', wipe_requested: 'Wipe requested', wipe_withdrawn: 'Wipe withdrawn', wiped: 'Handheld wiped',
  'activity.export_requested': 'Activity log export requested', 'activity.export_downloaded': 'Activity log export downloaded', 'activity.integrity_checked': 'Integrity check run',
};

const SPECIAL_WORDS: Record<string, string> = { csv: 'CSV', zpl: 'ZPL', api: 'API', id: 'ID', ip: 'IP', mfa: 'two-step', pin: 'PIN' };

export function humanize(text: string): string {
  const words = text.replace(/[._-]+/g, ' ').trim().split(/\s+/).filter(Boolean).map((w) => SPECIAL_WORDS[w.toLowerCase()] ?? w.toLowerCase());
  const s = words.join(' ');
  return s ? s[0].toUpperCase() + s.slice(1) : text;
}

export function actionLabel(action: string, module?: string): string {
  if (ACTIONS[action]) return ACTIONS[action];
  // Master data actions look like master.categories.create
  const m = /^master\.([\w-]+)\.(\w+)$/.exec(action);
  if (m) return `${humanize(m[1]).replace(/ies$/, 'y').replace(/s$/, '')} ${({ create: 'added', update: 'changed', deactivate: 'switched off', reactivate: 'switched on', export: 'exported', import: 'imported' } as Record<string, string>)[m[2]] ?? m[2]}`;
  if (action === 'master.import_revert') return 'Master import undone';
  return humanize(module && !action.includes('.') ? `${module} ${action}` : action);
}

export const knownActions = () => Object.keys(ACTIONS);

// ---- Links to the record an entry is about ----

const LINKS: Record<string, (id: string) => string> = {
  asset: (id) => `/assets/${id}`,
  user: (id) => `/users/${id}`,
  role: (id) => `/roles/${id}`,
  device: (id) => `/devices/handhelds/${id}`,
  location: (id) => `/locations/${id}`,
  transfer: (id) => `/operations/transfers/${id}`,
  scan_session: (id) => `/audits/sessions/${id}`,
  print_batch: (id) => `/tags/batches/${id}`,
  zpl_template: (id) => `/tags/templates/${id}`,
};
/** Tables to confirm the record is still there before offering a link. */
const EXISTS_IN: Record<string, string> = { asset: 'assets', user: 'users', role: 'roles', device: 'devices', location: 'locations', transfer: 'transfers', scan_session: 'scan_sessions', print_batch: 'print_batches' };

const PAGE_LINKS: Record<string, string> = { settings: '/settings', export: '/reports/exports', invite: '/users/invites', api_key: '/settings/integrations', webhook: '/settings/integrations' };

export async function linksFor(client: PoolClient, rows: Array<{ entity_type: string | null; entity_id: string | null }>): Promise<(r: { entity_type: string | null; entity_id: string | null }) => string | null> {
  const byType = new Map<string, Set<string>>();
  for (const r of rows) if (r.entity_type && r.entity_id && EXISTS_IN[r.entity_type]) (byType.get(r.entity_type) ?? byType.set(r.entity_type, new Set()).get(r.entity_type)!).add(r.entity_id);
  const alive = new Map<string, Set<string>>();
  for (const [type, ids] of byType) {
    const found = (await client.query<{ id: string }>(`SELECT id FROM app.${EXISTS_IN[type]} WHERE id = ANY($1::uuid[])`, [[...ids]])).rows;
    alive.set(type, new Set(found.map((f) => f.id)));
  }
  return (r) => {
    if (!r.entity_type) return null;
    if (r.entity_id && LINKS[r.entity_type]) return alive.get(r.entity_type)?.has(r.entity_id) ? LINKS[r.entity_type](r.entity_id) : null;
    return PAGE_LINKS[r.entity_type] ?? null;
  };
}

// ---- Hidden values (read-time twin of the database rule) ----

const SENSITIVE = new Set(['password', 'password_hash', 'new_password', 'current_password', 'totp', 'totp_secret', 'mfa_secret', 'recovery_codes', 'token', 'access_token', 'refresh_token', 'secret', 'signing_secret', 'smtp_password', 'api_key', 'key_hash', 'session', 'otp', 'code_hash', 'enrolment_code_value', 'private_key', 'authorization']);

export function redact(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redact);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([k, v]) => [k, SENSITIVE.has(k.toLowerCase()) ? '[hidden]' : redact(v)]));
  return value;
}

const FIELD_NAMES: Record<string, string> = { sessionIdleMinutes: 'Idle sign-out (minutes)', passwordMinLength: 'Password minimum length', lockoutAttempts: 'Lockout after attempts', lockoutMinutes: 'Lockout minutes', mfa: 'Two-step sign-in' };

/** Before → after as a list of changed fields, nested names joined with " › ". */
export function changesOf(before: unknown, after: unknown, limit = 60): Array<{ field: string; before: string; after: string }> {
  const out: Array<{ field: string; before: string; after: string }> = [];
  const show = (v: unknown) => (v === undefined || v === null || v === '' ? '—' : typeof v === 'object' ? JSON.stringify(v) : String(v));
  const walk = (b: unknown, a: unknown, path: string[]) => {
    if (out.length >= limit) return;
    const isObj = (x: unknown) => x !== null && typeof x === 'object' && !Array.isArray(x);
    if (isObj(a) || isObj(b)) {
      const keys = new Set([...Object.keys((isObj(b) ? b : {}) as object), ...Object.keys((isObj(a) ? a : {}) as object)]);
      for (const k of keys) walk((b as Record<string, unknown> | undefined)?.[k], (a as Record<string, unknown> | undefined)?.[k], [...path, k]);
      return;
    }
    if (JSON.stringify(b) === JSON.stringify(a)) return;
    const last = path[path.length - 1] ?? 'value';
    if (last === 'version') return;
    out.push({ field: path.map((p) => FIELD_NAMES[p] ?? humanize(p)).join(' › ') || 'Value', before: show(b).slice(0, 2000), after: show(a).slice(0, 2000) });
  };
  walk(redact(before), redact(after), []);
  return out;
}

// ---- Who may see what ----

export const isFailure = `(al.action IN ('user.sign_in_failed', 'user.locked', 'install_failed') OR al.action LIKE '%.rejected' OR al.action = 'rejected' OR al.action LIKE '%.failed')`;

const TAB_CATEGORIES: Record<string, string[] | null> = { all: null, sec: ['security', 'sign_in', 'export'], data: ['data', 'settings', 'device'] };

export interface ActivityFilters {
  tab?: string; q?: string; period?: string; from?: string; to?: string; user?: string; module?: string; branch?: string; category?: string; failed?: boolean; entity?: string;
}

const PERIODS: Record<string, string> = { '24h': '24 hours', '7d': '7 days', '30d': '30 days', '90d': '90 days', '12m': '12 months' };

/** WHERE for the signed-in person. Branch managers see their branches and their own entries; company-wide readers see all. */
export function activityWhere(auth: AuthSessionContext, f: ActivityFilters, opts: { ignoreTab?: boolean } = {}): { sql: string; args: unknown[] } {
  const args: unknown[] = [];
  const add = (v: unknown) => { args.push(v); return `$${args.length}`; };
  const where: string[] = [];
  if (!auth.scopeAll) where.push(`(al.branch_id = ANY(${add(auth.branchIds)}::uuid[]) OR al.actor_user_id = ${add(auth.userId)}::uuid)`);
  const cats = opts.ignoreTab ? null : TAB_CATEGORIES[f.tab ?? 'all'];
  if (cats) where.push(`al.category = ANY(${add(cats)}::text[])`);
  if (f.category) where.push(`al.category = ${add(f.category)}`);
  if (f.module) where.push(`al.module = ${add(f.module)}`);
  if (f.user) where.push(f.user === 'system' ? `(al.actor_user_id IS NULL AND al.actor_device_id IS NULL AND al.actor_api_key_id IS NULL)` : `al.actor_user_id = ${add(f.user)}::uuid`);
  if (f.branch) where.push(`al.branch_id = ${add(f.branch)}::uuid`);
  if (f.failed) where.push(isFailure);
  if (f.entity) {
    const [t, id] = f.entity.split(':');
    where.push(`al.entity_type = ${add(t)}`);
    if (id) where.push(`al.entity_id = ${add(id)}::uuid`);
  }
  if (f.period && PERIODS[f.period]) where.push(`al.occurred_at >= now() - interval '${PERIODS[f.period]}'`);
  if (f.from) where.push(`al.occurred_at >= ${add(f.from)}::date`);
  if (f.to) where.push(`al.occurred_at < (${add(f.to)}::date + 1)`);
  if (f.q) {
    const like = add(`%${f.q.replace(/[%_\\]/g, '\\$&')}%`);
    where.push(`(al.summary ILIKE ${like} OR host(al.ip) ILIKE ${like} OR al.action ILIKE ${like}
      OR EXISTS (SELECT 1 FROM app.users su WHERE su.id = al.actor_user_id AND (su.full_name ILIKE ${like} OR su.email::text ILIKE ${like}))
      OR EXISTS (SELECT 1 FROM app.devices sd WHERE sd.id = al.actor_device_id AND (sd.name ILIKE ${like} OR sd.serial_number ILIKE ${like})))`);
  }
  return { sql: where.length ? where.join(' AND ') : 'true', args };
}

export const ACTOR_JOINS = `
  LEFT JOIN app.users u ON u.id = al.actor_user_id
  LEFT JOIN app.roles r ON r.id = u.role_id
  LEFT JOIN app.devices d ON d.id = al.actor_device_id
  LEFT JOIN app.api_keys k ON k.id = al.actor_api_key_id
  LEFT JOIN app.branches b ON b.id = al.branch_id`;

export const ROW_COLUMNS = `
  al.seq::text AS seq, al.occurred_at, al.category, al.module, al.action, al.entity_type, al.entity_id::text AS entity_id, al.branch_id::text AS branch_id,
  al.summary, host(al.ip) AS ip, al.request_id, al.prev_hash, al.hash, al.before, al.after,
  al.actor_user_id::text AS actor_user_id, al.actor_device_id::text AS actor_device_id, al.actor_api_key_id::text AS actor_api_key_id,
  u.full_name AS user_name, r.name AS role_name, d.name AS device_name, k.name AS key_name, b.name AS branch_name`;

export interface ActivityDbRow {
  seq: string; occurred_at: Date; category: string; module: string; action: string; entity_type: string | null; entity_id: string | null; branch_id: string | null;
  summary: string; ip: string | null; request_id: string | null; prev_hash: string; hash: string; before: unknown; after: unknown;
  actor_user_id: string | null; actor_device_id: string | null; actor_api_key_id: string | null; user_name: string | null; role_name: string | null; device_name: string | null; key_name: string | null; branch_name: string | null;
}

export function actorOfRow(r: ActivityDbRow) {
  if (r.actor_user_id) return { kind: 'user' as const, id: r.actor_user_id, name: r.user_name ?? 'Former user', role: r.role_name };
  if (r.actor_device_id) return { kind: 'device' as const, id: r.actor_device_id, name: r.device_name ?? 'Handheld', role: null };
  if (r.actor_api_key_id) return { kind: 'api_key' as const, id: r.actor_api_key_id, name: r.key_name ?? 'API key', role: null };
  return { kind: 'system' as const, id: null, name: 'System', role: null };
}

export function presentRow(r: ActivityDbRow, link: string | null, detail = false) {
  const actor = actorOfRow(r);
  const changes = changesOf(r.before, r.after);
  return {
    id: r.seq,
    at: r.occurred_at,
    who: actor,
    category: r.category,
    categoryLabel: CATEGORY_LABELS[r.category] ?? humanize(r.category),
    module: r.module,
    moduleLabel: MODULE_LABELS[r.module] ?? humanize(r.module),
    action: r.action,
    label: actionLabel(r.action, r.module),
    summary: r.summary,
    branch: r.branch_id ? { id: r.branch_id, name: r.branch_name } : null,
    from: r.actor_device_id ? `Handheld ${r.device_name ?? ''}`.trim() : r.ip ?? (r.actor_user_id ? null : 'Server'),
    ip: r.ip,
    record: r.entity_type ? { type: r.entity_type, typeLabel: humanize(r.entity_type), id: r.entity_id, link } : null,
    hasChanges: changes.length > 0,
    ...(detail ? { changes, requestId: r.request_id, hash: r.hash, prevHash: r.prev_hash, occurredAtIso: r.occurred_at.toISOString() } : {}),
  };
}

// ---- The writer for new entries ----

export interface ActivityEntry {
  category: 'data' | 'security' | 'export' | 'sign_in' | 'device' | 'settings';
  module: string;
  action: string;
  summary: string;
  entityType?: string | null;
  entityId?: string | null;
  branchId?: string | null;
  before?: unknown;
  after?: unknown;
}

/** Writes one entry in the caller's transaction (if this fails, so does the action). The database hides sensitive values and fills the branch. */
export async function logActivity(
  client: PoolClient,
  who: { companyId: string; userId?: string | null; deviceId?: string | null; apiKeyId?: string | null; ip?: string | null; requestId?: string | null },
  e: ActivityEntry,
): Promise<void> {
  await client.query(
    `INSERT INTO app.activity_log (company_id, actor_user_id, actor_device_id, actor_api_key_id, ip, category, module, action, entity_type, entity_id, branch_id, summary, before, after, request_id)
     VALUES ($1, $2, $3, $4, $5::inet, $6, $7, $8, $9, $10, $11, $12, $13::jsonb, $14::jsonb, $15)`,
    [who.companyId, who.userId ?? null, who.deviceId ?? null, who.apiKeyId ?? null, who.ip ?? null, e.category, e.module, e.action, e.entityType ?? null, e.entityId ?? null, e.branchId ?? null, e.summary.slice(0, 900),
      e.before === undefined ? null : JSON.stringify(e.before), e.after === undefined ? null : JSON.stringify(e.after), who.requestId ?? null],
  );
}
