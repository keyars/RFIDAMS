import type { PoolClient } from 'pg';

/**
 * Global search: reads what was typed (or scanned, or pasted), then looks each allowed group up
 * under the person's own row security. Nothing is copied into a separate search table.
 */

export interface Item { id: string; type: string; title: string; subtitle: string; badge: string | null; url: string; rank: number }
export interface Found { items: Item[]; total: number; capped: boolean }
export interface SearchAuth { permissions: string[]; branchIds: string[]; scopeAll: boolean }
export interface Parsed {
  /** Cleaned text, as searched */
  text: string;
  tokens: string[];
  interpreted: { kind: 'asset' | 'location'; code: string; from: 'link' | 'scan' } | null;
  wrongCompany: boolean;
}

export const MAX_TOTAL = 1000;
export const LIKE = (v: string) => v.replace(/[\\%_]/g, (c) => `\\${c}`);

/** Trim, drop control characters and scanner prefixes, and read a pasted public link or LOC: value. */
export function parseQuery(raw: string, companyCode: string): Parsed {
  let text = raw.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 100);
  // Scanner symbology prefix such as ]Q1 or ]C1
  if (/^\][A-Za-z][0-9A-Za-z]/.test(text)) text = text.slice(3).trim();
  let interpreted: Parsed['interpreted'] = null;
  let wrongCompany = false;
  const link = /\/q\/([^/\s?#]+)\/(AST|LOC)\/([^/\s?#]+)/i.exec(text);
  if (link) {
    const safe = (s: string) => { try { return decodeURIComponent(s); } catch { return s; } };
    if (safe(link[1]).toUpperCase() !== companyCode.toUpperCase()) wrongCompany = true;
    else {
      interpreted = { kind: link[2].toUpperCase() === 'LOC' ? 'location' : 'asset', code: safe(link[3]).trim(), from: 'link' };
      text = interpreted.code;
    }
  } else if (/^LOC:/i.test(text)) {
    interpreted = { kind: 'location', code: text.slice(4).trim(), from: 'scan' };
    text = interpreted.code;
  }
  return { text, tokens: text.split(' ').filter(Boolean).slice(0, 6), interpreted, wrongCompany };
}

const has = (a: SearchAuth, key: string) => a.permissions.includes(key);

/** Every word must be found in at least one of the columns. Adds the parameters it needs. */
function tokenWhere(cols: string[], tokens: string[], params: unknown[]): string {
  return tokens
    .map((t) => {
      params.push(`%${LIKE(t)}%`);
      const n = params.length;
      return `(${cols.map((c) => `${c}::text ILIKE $${n}`).join(' OR ')})`;
    })
    .join(' AND ');
}

/** 0 exact code, 1 code starts with it, 2 a word of the name starts with it, 3 contains it. */
function tierSql(codeCols: string[], nameCols: string[], text: string, params: unknown[]): string {
  params.push(text.toUpperCase(), `${LIKE(text)}%`, `% ${LIKE(text)}%`);
  const e = params.length - 2;
  const p = params.length - 1;
  const w = params.length;
  const whens: string[] = [];
  if (codeCols.length) {
    whens.push(`WHEN ${codeCols.map((c) => `upper(${c}::text) = $${e}`).join(' OR ')} THEN 0`);
    whens.push(`WHEN ${codeCols.map((c) => `${c}::text ILIKE $${p}`).join(' OR ')} THEN 1`);
  }
  if (nameCols.length) whens.push(`WHEN ${nameCols.map((c) => `${c}::text ILIKE $${p} OR ${c}::text ILIKE $${w}`).join(' OR ')} THEN 2`);
  // The parameters are always referenced, so the statement never has an unused one
  return `CASE ${whens.join(' ')} WHEN $${e}::text IS NULL AND $${p}::text IS NULL AND $${w}::text IS NULL THEN 9 ELSE 3 END`;
}

async function capCount(client: PoolClient, from: string, where: string, params: unknown[]): Promise<number> {
  const r = await client.query<{ n: number }>(`SELECT count(*)::int AS n FROM (SELECT 1 FROM ${from} WHERE ${where} LIMIT ${MAX_TOTAL + 1}) x`, params);
  return r.rows[0].n;
}
const done = (items: Item[], total: number): Found => ({ items, total: Math.min(total, MAX_TOTAL), capped: total > MAX_TOTAL });

// ---------------------------------------------------------------- assets
/** The same text in the spellings codes are stored in, so equality can use the ordinary indexes. */
const spellings = (t: string) => [...new Set([t, t.toUpperCase(), t.toLowerCase()])];
/** RFID numbers and barcodes only make sense for code-like words, so plain words skip those two columns. */
const codeLike = (t: string) => /\d/.test(t) || t.length >= 6;

export async function searchAssets(client: PoolClient, q: Parsed, branch: string | null, limit: number, offset: number): Promise<Found> {
  // Up to three words are matched together; the database functions apply the company and branch rules themselves
  const words = q.tokens.slice(0, 3);
  const single = words.length === 1;
  const slots = <T>(list: T[]): Array<T | null> => [0, 1, 2].map((i) => list[i] ?? null);
  const like = slots(words.map((t) => `%${LIKE(t)}%`));
  const codeish = slots(words.map(codeLike));
  const multi = words.length > 1;
  const total = (await client.query<{ n: number }>(`SELECT app.search_assets_count($1::text[], $2::boolean[], $3, $4::uuid) AS n`, [like, codeish, multi, branch])).rows[0].n;

  const need = limit + offset;
  const picked: Array<{ id: string; tier: number }> = [];
  const take = async (tier: number) => {
    if (picked.length >= need) return;
    const ids = (await client.query<{ id: string }>(
      `SELECT id FROM app.search_assets_ids($1, $2::text[], $3::boolean[], $4, $5::text[], $6, $7, $8::uuid, $9::uuid[], $10)`,
      [tier, like, codeish, multi, single ? spellings(q.text) : [], `${LIKE(q.text)}%`, `% ${LIKE(q.text)}%`, branch, picked.map((x) => x.id), need - picked.length],
    )).rows;
    for (const r of ids) picked.push({ id: r.id, tier });
  };
  if (single) { await take(0); await take(1); }
  await take(2);
  await take(3);

  const slice = picked.slice(offset, offset + limit);
  // The rows themselves are read under row security, so anything the person may not see drops out here
  const rows = slice.length
    ? (await client.query(
        `SELECT a.id, a.asset_code, a.name, a.status, a.is_active, l.name AS location_name, b.name AS branch_name
           FROM app.assets a JOIN app.locations l ON l.id = a.location_id JOIN app.branches b ON b.id = a.branch_id
          WHERE a.id = ANY($1::uuid[])`, [slice.map((x) => x.id)])).rows
    : [];
  const byId = new Map(rows.map((r) => [r.id as string, r]));
  const items: Item[] = [];
  for (const { id, tier } of slice) {
    const r = byId.get(id);
    if (!r) continue;
    items.push({
      id, type: 'asset', title: String(r.name), subtitle: `${r.asset_code} · ${r.location_name}${branch ? '' : ` · ${r.branch_name}`}`,
      badge: !r.is_active ? 'Removed' : r.status === 'disposed' ? 'Disposed' : r.status === 'missing' ? 'Missing' : r.status === 'checked_out' ? 'Checked out' : null,
      url: `/assets/${id}`, rank: tier,
    });
  }
  // A tag that was replaced: "was on this asset"
  if (offset === 0 && items.length < limit && /^[0-9a-f]{6,}$/i.test(q.text)) {
    const old = (await client.query(
      `SELECT DISTINCT ON (a.id) a.id, a.asset_code, a.name, t.epc FROM app.asset_tags t JOIN app.assets a ON a.id = t.asset_id
        WHERE t.state <> 'active' AND t.epc ILIKE $1 ${branch ? 'AND a.branch_id = $3' : ''} ORDER BY a.id LIMIT $2`,
      branch ? [`%${LIKE(q.text)}%`, limit - items.length, branch] : [`%${LIKE(q.text)}%`, limit - items.length],
    )).rows;
    for (const r of old) if (!items.some((i) => i.id === r.id)) items.push({ id: r.id, type: 'asset', title: r.name, subtitle: `${r.asset_code} · old tag ${r.epc}`, badge: 'Old tag', url: `/assets/${r.id}`, rank: 3 });
  }
  return done(items, Math.max(total, items.length));
}

// ---------------------------------------------------------------- locations
export async function searchLocations(client: PoolClient, q: Parsed, branch: string | null, limit: number, offset: number): Promise<Found> {
  const params: unknown[] = [];
  let where = `(${tokenWhere(['l.code', 'l.name'], q.tokens, params)}) AND l.is_active = true`;
  if (branch) { params.push(branch); where += ` AND l.branch_id = $${params.length}`; }
  const total = await capCount(client, 'app.locations l', where, [...params]);
  const tier = tierSql(['l.code', 'l.location_tag_qr', 'l.location_tag_epc'], ['l.name'], q.text, params);
  params.push(limit, offset);
  const rows = (await client.query(
    `SELECT l.id, l.code, l.name, l.type::text AS type, b.name AS branch_name, ${tier} AS tier
       FROM app.locations l JOIN app.branches b ON b.id = l.branch_id
      WHERE ${where} ORDER BY tier, l.depth, l.name LIMIT $${params.length - 1} OFFSET $${params.length}`,
    params,
  )).rows;
  return done(rows.map((r) => ({ id: r.id, type: 'location', title: r.name, subtitle: `${r.code} · ${r.branch_name}`, badge: null, url: `/locations/${encodeURIComponent(r.code)}`, rank: r.tier })), total);
}

// ---------------------------------------------------------------- people
export async function searchPeople(client: PoolClient, auth: SearchAuth, q: Parsed, limit: number, offset: number): Promise<Found> {
  const parts: string[] = [];
  const params: unknown[] = [];
  if (has(auth, 'user.read')) {
    const w = tokenWhere(['u.full_name', 'u.email'], q.tokens, params);
    const t = tierSql(['u.email', 'u.login_id'], ['u.full_name'], q.text, params);
    parts.push(`SELECT u.id::text AS id, 'user' AS type, u.full_name AS title, u.email::text AS subtitle, CASE WHEN u.status::text <> 'active' THEN initcap(u.status::text) END AS badge, '/users/' || u.id AS url, ${t} AS tier FROM app.users u WHERE ${w}`);
  }
  if (has(auth, 'master.read')) {
    const w = tokenWhere(['e.full_name', 'e.employee_code', 'e.badge_value', 'e.email'], q.tokens, params);
    const t = tierSql(['e.employee_code', 'e.badge_value'], ['e.full_name'], q.text, params);
    parts.push(`SELECT e.id::text, 'employee', e.full_name, e.employee_code || coalesce(' · ' || e.job_title, ''), CASE WHEN NOT e.is_active THEN 'Inactive' WHEN e.left_on IS NOT NULL THEN 'Leaving' END, '/masters/employees?q=' || e.employee_code, ${t} FROM app.employees e WHERE ${w}`);
  }
  if (!parts.length) return done([], 0);
  const base = parts.join(' UNION ALL ');
  const total = (await client.query<{ n: number }>(`SELECT count(*)::int AS n FROM (${base}) x`, params)).rows[0].n;
  params.push(limit, offset);
  const rows = (await client.query(`SELECT * FROM (${base}) x(id, type, title, subtitle, badge, url, tier) ORDER BY tier, title LIMIT $${params.length - 1} OFFSET $${params.length}`, params)).rows;
  return done(rows.map((r) => ({ id: r.id, type: r.type, title: r.title, subtitle: r.subtitle, badge: r.badge, url: r.url, rank: r.tier })), total);
}

// ---------------------------------------------------------------- handhelds
export async function searchDevices(client: PoolClient, q: Parsed, branch: string | null, limit: number, offset: number): Promise<Found> {
  const params: unknown[] = [];
  let where = tokenWhere(['d.name', 'd.serial_number'], q.tokens, params);
  if (branch) { params.push(branch); where += ` AND d.branch_id = $${params.length}`; }
  const total = await capCount(client, 'app.devices d', where, [...params]);
  const tier = tierSql(['d.serial_number', 'd.name'], [], q.text, params);
  params.push(limit, offset);
  const rows = (await client.query(
    `SELECT d.id, d.name, d.serial_number, d.status::text AS status, b.name AS branch_name, ${tier} AS tier
       FROM app.devices d JOIN app.branches b ON b.id = d.branch_id
      WHERE ${where} ORDER BY tier, d.name LIMIT $${params.length - 1} OFFSET $${params.length}`,
    params,
  )).rows;
  return done(rows.map((r) => ({ id: r.id, type: 'device', title: r.name, subtitle: `${r.serial_number} · ${r.branch_name}`, badge: r.status === 'active' || r.status === 'approved' ? null : String(r.status).replace(/_/g, ' '), url: `/devices/handhelds/${r.id}`, rank: r.tier })), total);
}

// ---------------------------------------------------------------- records
export async function searchRecords(client: PoolClient, auth: SearchAuth, q: Parsed, branch: string | null, limit: number, offset: number): Promise<Found> {
  const parts: string[] = [];
  const params: unknown[] = [];
  const br = (cols: string[]) => { if (!branch) return ''; params.push(branch); return ` AND (${cols.map((c) => `${c} = $${params.length}`).join(' OR ')})`; };
  if (has(auth, 'operation.read')) {
    let w = tokenWhere(['t.transfer_code'], q.tokens, params); let t = tierSql(['t.transfer_code'], [], q.text, params);
    parts.push(`SELECT t.id::text AS id, 'transfer' AS type, t.transfer_code AS title, 'Transfer · ' || t.item_count || ' assets' AS subtitle, initcap(replace(t.status::text, '_', ' ')) AS badge, '/operations/transfers/' || t.id AS url, ${t} AS tier FROM app.transfers t WHERE ${w}${br(['t.from_branch_id', 't.to_branch_id'])}`);
    w = tokenWhere(['c.checkout_code', 'a.asset_code', 'e.full_name'], q.tokens, params); t = tierSql(['c.checkout_code'], ['e.full_name'], q.text, params);
    parts.push(`SELECT c.id::text, 'checkout', c.checkout_code, 'Check-out · ' || a.asset_code || ' to ' || e.full_name, initcap(replace(c.status::text, '_', ' ')), '/operations/check-outs?q=' || c.checkout_code, ${t} FROM app.checkouts c JOIN app.assets a ON a.id = c.asset_id JOIN app.employees e ON e.id = c.employee_id WHERE ${w}${br(['a.branch_id'])}`);
    w = tokenWhere(['d.disposal_code'], q.tokens, params); t = tierSql(['d.disposal_code'], [], q.text, params);
    parts.push(`SELECT d.id::text, 'disposal', d.disposal_code, 'Disposal · ' || coalesce(array_length(d.asset_ids, 1), 0) || ' assets', initcap(replace(d.status::text, '_', ' ')), '/operations/disposals?q=' || d.disposal_code, ${t} FROM app.disposals d WHERE ${w}${br(['d.branch_id'])}`);
  }
  if (has(auth, 'audit.read')) {
    const w = tokenWhere(['p.plan_code', 'p.name'], q.tokens, params); const t = tierSql(['p.plan_code'], ['p.name'], q.text, params);
    parts.push(`SELECT p.id::text, 'audit_plan', p.name, 'Audit plan · ' || p.plan_code, initcap(p.status::text), '/audits/plans', ${t} FROM app.audit_plans p WHERE ${w}`);
  }
  if (has(auth, 'tag.read')) {
    const w = tokenWhere(['pb.batch_code'], q.tokens, params); const t = tierSql(['pb.batch_code'], [], q.text, params);
    parts.push(`SELECT pb.id::text, 'print_batch', pb.batch_code, 'Print batch · ' || pb.asset_count || ' labels', initcap(replace(pb.status::text, '_', ' ')), '/tags/batches/' || pb.batch_code, ${t} FROM app.print_batches pb WHERE ${w}${br(['pb.branch_id'])}`);
  }
  if (has(auth, 'missing.read')) {
    const w = tokenWhere(['a.asset_code', 'a.name'], q.tokens, params); const t = tierSql(['a.asset_code'], ['a.name'], q.text, params);
    parts.push(`SELECT m.id::text, 'missing_case', a.name, 'Missing case · ' || a.asset_code, initcap(replace(m.status::text, '_', ' ')), '/missing/workbench?q=' || a.asset_code, ${t} FROM app.missing_cases m JOIN app.assets a ON a.id = m.asset_id WHERE ${w}${br(['a.branch_id'])}`);
  }
  if (!parts.length) return done([], 0);
  const base = parts.join(' UNION ALL ');
  const total = (await client.query<{ n: number }>(`SELECT count(*)::int AS n FROM (${base}) x`, params)).rows[0].n;
  params.push(limit, offset);
  const rows = (await client.query(`SELECT * FROM (${base}) x(id, type, title, subtitle, badge, url, tier) ORDER BY tier, title LIMIT $${params.length - 1} OFFSET $${params.length}`, params)).rows;
  return done(rows.map((r) => ({ id: r.id, type: r.type, title: r.title, subtitle: r.subtitle, badge: r.badge, url: r.url, rank: r.tier })), total);
}

// ---------------------------------------------------------------- setup lists
export async function searchSetup(client: PoolClient, auth: SearchAuth, q: Parsed, limit: number, offset: number): Promise<Found> {
  const parts: string[] = [];
  const params: unknown[] = [];
  const add = (type: string, label: string, table: string, alias: string, codeCol: string | null, url: (a: string) => string, perm: string) => {
    if (!has(auth, perm)) return;
    const cols = [`${alias}.name`, ...(codeCol ? [`${alias}.${codeCol}`] : [])];
    const w = tokenWhere(cols, q.tokens, params);
    const t = tierSql(codeCol ? [`${alias}.${codeCol}`] : [], [`${alias}.name`], q.text, params);
    parts.push(`SELECT ${alias}.id::text AS id, '${type}' AS type, ${alias}.name AS title, '${label}'${codeCol ? ` || ' · ' || ${alias}.${codeCol}` : ''} AS subtitle, NULL::text AS badge, ${url(alias)} AS url, ${t} AS tier FROM app.${table} ${alias} WHERE ${w}`);
  };
  add('category', 'Category', 'categories', 'c', 'code', (a) => `'/masters/categories?q=' || ${a}.code`, 'master.read');
  add('manufacturer', 'Manufacturer', 'manufacturers', 'mf', null, (a) => `'/masters/manufacturers?q=' || ${a}.name`, 'master.read');
  add('model', 'Model', 'models', 'mo', null, (a) => `'/masters/models?q=' || ${a}.name`, 'master.read');
  add('vendor', 'Vendor', 'vendors', 'v', 'code', (a) => `'/masters/vendors?q=' || ${a}.code`, 'master.read');
  add('tag_type', 'Tag type', 'tag_types', 'tt', 'code', (a) => `'/masters/tag-types?q=' || ${a}.code`, 'tag.read');
  add('template', 'ZPL template', 'zpl_templates', 'zt', null, (a) => `'/tags/templates/' || ${a}.id`, 'tag.read');
  add('role', 'Role', 'roles', 'r', null, (a) => `'/roles/' || ${a}.id`, 'user.read');
  if (!parts.length) return done([], 0);
  const base = parts.join(' UNION ALL ');
  const total = (await client.query<{ n: number }>(`SELECT count(*)::int AS n FROM (${base}) x`, params)).rows[0].n;
  params.push(limit, offset);
  const rows = (await client.query(`SELECT * FROM (${base}) x(id, type, title, subtitle, badge, url, tier) ORDER BY tier, title LIMIT $${params.length - 1} OFFSET $${params.length}`, params)).rows;
  return done(rows.map((r) => ({ id: r.id, type: r.type, title: r.title, subtitle: r.subtitle, badge: r.badge, url: r.url, rank: r.tier })), total);
}

// ---------------------------------------------------------------- go to
interface Page { label: string; url: string; perm: string | null; words: string }
const PAGES: Page[] = [
  { label: 'Dashboard', url: '/', perm: null, words: 'home overview' },
  { label: 'Assets', url: '/assets', perm: 'asset.read', words: 'register list' },
  { label: 'Add an asset', url: '/assets/new', perm: 'asset.create', words: 'new create register' },
  { label: 'Import assets', url: '/assets/import', perm: 'asset.import', words: 'csv upload excel' },
  { label: 'Locations', url: '/locations', perm: 'location.read', words: 'rooms buildings floors places' },
  { label: 'Masters', url: '/masters', perm: 'master.read', words: 'lists setup' },
  { label: 'Categories', url: '/masters/categories', perm: 'master.read', words: 'master' },
  { label: 'Employees', url: '/masters/employees', perm: 'master.read', words: 'master staff people custodians' },
  { label: 'Vendors', url: '/masters/vendors', perm: 'master.read', words: 'master suppliers' },
  { label: 'Custom fields', url: '/masters/custom-fields', perm: 'master.read', words: 'master extra' },
  { label: 'Print tags', url: '/tags/print', perm: 'tag.read', words: 'labels zpl rfid printing' },
  { label: 'Print batches', url: '/tags/batches', perm: 'tag.read', words: 'labels history' },
  { label: 'Tag types', url: '/tags/types', perm: 'tag.read', words: 'rfid labels' },
  { label: 'ZPL templates', url: '/tags/templates', perm: 'tag.read', words: 'label layout' },
  { label: 'Audits today', url: '/audits/today', perm: 'audit.read', words: 'counts stocktake' },
  { label: 'Audit plans', url: '/audits/plans', perm: 'audit.read', words: 'schedule' },
  { label: 'Missing assets', url: '/missing/workbench', perm: 'missing.read', words: 'lost cases watchlist' },
  { label: 'Transfers', url: '/operations/transfers', perm: 'operation.read', words: 'move between branches' },
  { label: 'Check-outs', url: '/operations/check-outs', perm: 'operation.read', words: 'lend loans custody' },
  { label: 'Disposals', url: '/operations/disposals', perm: 'operation.read', words: 'scrap sell write-off' },
  { label: 'Maintenance', url: '/operations/maintenance', perm: 'operation.read', words: 'service repair' },
  { label: 'Reports', url: '/reports', perm: 'report.read', words: 'export analytics' },
  { label: 'Handhelds', url: '/devices/handhelds', perm: 'device.read', words: 'devices scanners chainway' },
  { label: 'Users', url: '/users', perm: 'user.read', words: 'people accounts invites' },
  { label: 'Roles', url: '/roles', perm: 'user.read', words: 'permissions' },
  { label: 'Settings › Company', url: '/settings/company', perm: 'settings.read', words: 'name branding time zone' },
  { label: 'Settings › Numbering', url: '/settings/numbering', perm: 'settings.read', words: 'ids patterns' },
  { label: 'Settings › Security', url: '/settings/security', perm: 'settings.read', words: 'password two-step pin session' },
  { label: 'Settings › Notifications', url: '/settings/notifications', perm: 'settings.read', words: 'email alerts' },
  { label: 'Settings › Integrations', url: '/settings/integrations', perm: 'settings.read', words: 'api keys webhooks erp' },
  { label: 'Settings › Public links', url: '/settings/public-links', perm: 'settings.read', words: 'qr web link' },
  { label: 'Settings › Data and backups', url: '/settings/data-and-backups', perm: 'settings.read', words: 'retention export restore' },
  { label: 'Notifications', url: '/notifications', perm: null, words: 'inbox alerts' },
  { label: 'Activity log', url: '/activity', perm: 'activity.read', words: 'audit trail history who did' },
];
export function searchPages(auth: SearchAuth, q: Parsed, limit: number): Found {
  const toks = q.tokens.map((t) => t.toLowerCase());
  const hits = PAGES.filter((p) => !p.perm || has(auth, p.perm)).filter((p) => {
    const words = `${p.label} ${p.words}`.toLowerCase().replace(/[›]/g, ' ').split(/\s+/);
    return toks.every((t) => words.some((w) => w.startsWith(t)));
  });
  const score = (p: Page) => (p.label.toLowerCase().startsWith(q.text.toLowerCase()) ? 0 : 1);
  hits.sort((a, b) => score(a) - score(b));
  return done(hits.slice(0, limit).map((p) => ({ id: p.url, type: 'page', title: p.label, subtitle: 'Go to page', badge: null, url: p.url, rank: score(p) })), hits.length);
}

// ---------------------------------------------------------------- exact match (scans)
export async function findExact(client: PoolClient, auth: SearchAuth, q: Parsed): Promise<Item | null> {
  const code = q.text;
  if (!code || /\s/.test(code)) return null;
  const U = code.toUpperCase();
  const hits: Item[] = [];
  const asset = !q.interpreted || q.interpreted.kind === 'asset';
  const loc = !q.interpreted || q.interpreted.kind === 'location';
  if (asset && has(auth, 'asset.read')) {
    const r = await client.query(`SELECT id, asset_code, name FROM app.assets WHERE asset_code = ANY($1::text[]) OR barcode_value = ANY($1::text[]) OR current_epc = ANY($1::text[]) OR serial_number = ANY($1::text[]) LIMIT 3`, [spellings(code)]);
    for (const x of r.rows) hits.push({ id: x.id, type: 'asset', title: x.name, subtitle: x.asset_code, badge: null, url: `/assets/${x.id}`, rank: 0 });
  }
  if (loc && has(auth, 'location.read')) {
    const r = await client.query(`SELECT id, code, name FROM app.locations WHERE code = ANY($1::text[]) OR location_tag_qr = ANY($1::text[]) OR location_tag_epc = ANY($1::text[]) LIMIT 3`, [[...spellings(code), `LOC:${U}`]]);
    for (const x of r.rows) hits.push({ id: x.id, type: 'location', title: x.name, subtitle: x.code, badge: null, url: `/locations/${encodeURIComponent(x.code)}`, rank: 0 });
  }
  if (!q.interpreted) {
    const one = async (perm: string, sql: string, type: string, url: (r: Record<string, string>) => string) => {
      if (!has(auth, perm)) return;
      for (const x of (await client.query(sql, [U])).rows) hits.push({ id: x.id, type, title: x.title, subtitle: x.subtitle ?? '', badge: null, url: url(x), rank: 0 });
    };
    await one('device.read', `SELECT id, name AS title, serial_number AS subtitle FROM app.devices WHERE upper(serial_number) = $1 LIMIT 2`, 'device', (r) => `/devices/handhelds/${r.id}`);
    await one('operation.read', `SELECT id, transfer_code AS title FROM app.transfers WHERE upper(transfer_code) = $1 LIMIT 2`, 'transfer', (r) => `/operations/transfers/${r.id}`);
    await one('operation.read', `SELECT id, checkout_code AS title FROM app.checkouts WHERE upper(checkout_code) = $1 LIMIT 2`, 'checkout', (r) => `/operations/check-outs?q=${r.title}`);
    await one('operation.read', `SELECT id, disposal_code AS title FROM app.disposals WHERE upper(disposal_code) = $1 LIMIT 2`, 'disposal', (r) => `/operations/disposals?q=${r.title}`);
    await one('audit.read', `SELECT id, name AS title, plan_code AS subtitle FROM app.audit_plans WHERE upper(plan_code) = $1 LIMIT 2`, 'audit_plan', (r) => `/audits/plans?q=${r.subtitle}`);
    await one('tag.read', `SELECT id, batch_code AS title FROM app.print_batches WHERE upper(batch_code) = $1 LIMIT 2`, 'print_batch', (r) => `/tags/batches/${r.title}`);
  }
  return hits.length === 1 ? hits[0] : null;
}
