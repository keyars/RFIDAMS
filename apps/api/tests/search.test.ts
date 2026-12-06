import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pool } from '../src/db.js';
import { operationsContext, type OperationsContext } from './operations-helpers.js';

/** Runs against the live dev database. Recent searches written here are removed at the end. */
describe('RFIDAMS global search', () => {
  let t: OperationsContext;
  let company = '';
  let asset: { id: string; code: string; name: string; barcode: string; epc: string | null; branch: string };
  let otherBranchAsset: { id: string; code: string; branch: string };
  let loc: { id: string; code: string };
  const perms: Record<string, string[]> = {};
  const search = async (q: string, cookie = t.sara, extra = '') => {
    const r = await t.get(`/api/search?q=${encodeURIComponent(q)}${extra}`, cookie);
    expect(r.statusCode, r.body.slice(0, 300)).toBe(200);
    return r.json();
  };
  const keys = (j: any) => j.groups.map((g: any) => g.key);
  const permsOf = async (email: string) => (await pool.query<{ permission_key: string }>(
    `SELECT rp.permission_key FROM app.users u JOIN app.role_permissions rp ON rp.role_id = u.role_id WHERE u.email = $1`, [email])).rows.map((r) => r.permission_key);

  beforeAll(async () => {
    t = await operationsContext();
    company = (await pool.query(`SELECT code FROM app.companies LIMIT 1`)).rows[0].code;
    const a = (await pool.query(
      `SELECT id, asset_code, name, barcode_value, current_epc, branch_id FROM app.assets WHERE is_active AND current_epc IS NOT NULL AND length(name) > 8 ORDER BY created_at DESC LIMIT 1`)).rows[0];
    asset = { id: a.id, code: a.asset_code, name: a.name, barcode: a.barcode_value, epc: a.current_epc, branch: a.branch_id };
    const o = (await pool.query(`SELECT id, asset_code, branch_id FROM app.assets WHERE is_active AND branch_id <> $1 ORDER BY created_at DESC LIMIT 1`, [a.branch_id])).rows[0];
    otherBranchAsset = { id: o.id, code: o.asset_code, branch: o.branch_id };
    const l = (await pool.query(`SELECT id, code FROM app.locations WHERE is_active AND location_tag_qr IS NOT NULL LIMIT 1`)).rows[0];
    loc = { id: l.id, code: l.code };
    for (const [name, email] of [['sara', 'sara'], ['omar', 'omar'], ['leena', 'leena']] as const) {
      const row = (await pool.query(`SELECT email FROM app.users WHERE email ILIKE $1 LIMIT 1`, [`${email}%`])).rows[0];
      perms[name] = row ? await permsOf(row.email) : [];
    }
  }, 90_000);

  afterAll(async () => {
    await pool.query(`DELETE FROM app.search_recent WHERE query LIKE 'zz-search-test%' OR entity_id LIKE 'zz-search-test%'`);
    await t.app.inject({ method: 'DELETE', url: '/api/search/recent', headers: { cookie: t.omar } });
  });

  it('opens an asset straight away on an exact scan: code, barcode, RFID number, scanner prefix, pasted link', async () => {
    for (const typed of [asset.code, asset.code.toLowerCase(), asset.barcode, asset.epc!, `]Q1${asset.code}`, `https://anywhere.test/q/${company}/AST/${encodeURIComponent(asset.code)}`]) {
      const j = await search(typed);
      expect(j.exact, typed).toMatchObject({ type: 'asset', id: asset.id, url: `/assets/${asset.id}` });
    }
    const link = await search(`https://x.test/q/${company}/AST/${asset.code}`);
    expect(link.interpreted).toMatchObject({ kind: 'asset', code: asset.code, from: 'link' });
    expect(keys(link)).not.toContain('locations');
  });

  it('reads a location link and the plain LOC: value, and refuses a link for another company', async () => {
    for (const typed of [`LOC:${loc.code}`, `https://x.test/q/${company}/LOC/${encodeURIComponent(loc.code)}`]) {
      const j = await search(typed);
      expect(j.interpreted).toMatchObject({ kind: 'location', code: loc.code });
      expect(j.exact).toMatchObject({ type: 'location', id: loc.id });
    }
    const wrong = await search(`https://x.test/q/NOT-US/AST/${asset.code}`);
    expect(wrong.wrongCompany).toBe(true);
    expect(wrong.groups).toEqual([]);
    expect(wrong.exact).toBeNull();
  });

  it('finds by name with the best matches first, and by several words', async () => {
    const word = asset.name.split(' ')[0];
    const j = await search(word);
    const assets = j.groups.find((g: any) => g.key === 'assets');
    expect(assets.total).toBeGreaterThan(0);
    const ranks = assets.items.map((i: any) => i.rank);
    expect(ranks).toEqual([...ranks].sort((a: number, b: number) => a - b));
    const two = await search(asset.name.split(' ').slice(0, 2).join(' '));
    expect(two.groups.find((g: any) => g.key === 'assets')?.total ?? 0).toBeGreaterThan(0);
  });

  it('treats % and _ as plain letters and ignores one-letter searches', async () => {
    for (const q of ['%%', '__', '\\']) expect(keys(await search(q))).not.toContain('assets');
    const one = await search('a');
    expect(one.groups).toEqual([]);
    const long = await search('x'.repeat(250));
    expect(long.normalised.length).toBeLessThanOrEqual(100);
  });

  it('never returns financial values', async () => {
    const r = await t.get(`/api/search?q=${encodeURIComponent(asset.name.split(' ')[0])}`);
    for (const word of ['"cost"', 'book_value', 'bookValue', 'purchase_price', 'salvage']) expect(r.body).not.toContain(word);
  });

  it('follows the branch chosen at the top, says how many are elsewhere, and keeps a branch manager in their branches', async () => {
    const own = await search(asset.code, t.sara, `&branch=${asset.branch}`);
    expect(keys(own)).toContain('assets');
    const away = await search(otherBranchAsset.code, t.sara, `&branch=${asset.branch}`);
    expect(keys(away)).not.toContain('assets');
    expect(away.otherBranches?.assets).toBeGreaterThanOrEqual(1);
    // every asset in a branch-filtered list belongs to that branch
    const word = asset.name.split(' ')[0];
    const filtered = await search(word, t.sara, `&branch=${asset.branch}&limit=10`);
    const ids = filtered.groups.find((g: any) => g.key === 'assets').items.map((i: any) => i.id);
    const rows = (await pool.query(`SELECT DISTINCT branch_id FROM app.assets WHERE id = ANY($1::uuid[])`, [ids])).rows;
    expect(rows.map((r) => r.branch_id)).toEqual([asset.branch]);
    // a branch manager cannot reach a branch that is not theirs, nor find its assets
    const mine = (await t.get('/api/branches', t.omar)).json();
    const mineIds: string[] = (mine.branches ?? []).map((b: any) => b.id);
    if (!mine.scopeAll && mineIds.length) {
      const foreign = (await pool.query(`SELECT id, asset_code FROM app.assets WHERE branch_id <> ALL($1::uuid[]) AND is_active LIMIT 1`, [mineIds])).rows[0];
      const j = await search(foreign.asset_code, t.omar);
      expect(j.exact).toBeNull();
      expect(keys(j)).not.toContain('assets');
      const bad = await t.get(`/api/search?q=${foreign.asset_code}&branch=${(await pool.query(`SELECT branch_id FROM app.assets WHERE id = $1`, [foreign.id])).rows[0].branch_id}`, t.omar);
      expect(bad.statusCode).toBe(403);
    }
  });

  it('shows each person only the groups they may read', async () => {
    for (const [name, cookie] of [['sara', t.sara], ['omar', t.omar], ['leena', t.leena]] as const) {
      const p = perms[name];
      const j = await search('te', cookie);
      const k = keys(j);
      if (!p.includes('asset.read')) expect(k).not.toContain('assets');
      if (!p.includes('location.read')) expect(k).not.toContain('locations');
      if (!p.includes('device.read')) expect(k).not.toContain('devices');
      if (!p.includes('user.read') && !p.includes('master.read')) expect(k).not.toContain('people');
      const goto = j.groups.find((g: any) => g.key === 'pages');
      for (const item of goto?.items ?? []) if (item.url.startsWith('/settings') && !p.includes('settings.read')) throw new Error(`${name} was offered ${item.url}`);
      if (!p.includes('device.read')) expect((await t.get('/api/search/page?q=te&type=devices', cookie)).statusCode).toBe(403);
    }
    const goto = await search('public links');
    expect(goto.groups.find((g: any) => g.key === 'pages').items.some((i: any) => i.url === '/settings/public-links')).toBe(true);
  });

  it('lists a whole group on the results page, in pages', async () => {
    const word = asset.name.split(' ')[0];
    const p1 = (await t.get(`/api/search/page?q=${encodeURIComponent(word)}&type=assets&page=1`)).json();
    expect(p1.items.length).toBeGreaterThan(0);
    expect(p1.items.length).toBeLessThanOrEqual(25);
    if (p1.total > 25) {
      const p2 = (await t.get(`/api/search/page?q=${encodeURIComponent(word)}&type=assets&page=2`)).json();
      expect(p2.items.length).toBeGreaterThan(0);
      expect(p2.items[0].id).not.toBe(p1.items[0].id);
    }
    expect((await t.get('/api/search/page?q=x&type=bogus')).statusCode).toBe(400);
  });

  it('keeps recent searches and opened items private, 8 at most, and clears them on request', async () => {
    const post = (cookie: string, payload: object) => t.app.inject({ method: 'POST', url: '/api/search/recent', headers: { cookie }, payload });
    expect((await post(t.omar, { query: 'zz-search-test omar' })).statusCode).toBe(204);
    expect((await post(t.omar, { type: 'asset', id: 'zz-search-test-1', label: 'Something', url: '/assets/zz' })).statusCode).toBe(204);
    expect((await post(t.omar, { type: 'asset', id: 'x', label: 'Evil', url: 'https://evil.test' })).statusCode).toBe(400);
    expect((await post(t.omar, { query: 'a' })).statusCode).toBe(400);
    for (let i = 0; i < 11; i++) await post(t.sara, { query: `zz-search-test ${i}` });
    const mine = (await t.get('/api/search/recent', t.omar)).json();
    expect(mine.searches.map((s: any) => s.query)).toContain('zz-search-test omar');
    expect(mine.items.map((s: any) => s.id)).toContain('zz-search-test-1');
    const saras = (await t.get('/api/search/recent')).json();
    expect(saras.searches.length).toBeLessThanOrEqual(8);
    expect(JSON.stringify(saras)).not.toContain('zz-search-test omar');
    // the same search again moves it to the top, it does not repeat
    await post(t.sara, { query: 'ZZ-SEARCH-TEST 3' });
    const again = (await t.get('/api/search/recent')).json();
    expect(again.searches[0].query).toBe('ZZ-SEARCH-TEST 3');
    expect(again.searches.filter((s: any) => s.query.toLowerCase() === 'zz-search-test 3')).toHaveLength(1);
    expect((await t.app.inject({ method: 'DELETE', url: '/api/search/recent', headers: { cookie: t.omar } })).statusCode).toBe(204);
    const gone = (await t.get('/api/search/recent', t.omar)).json();
    expect(gone.searches).toEqual([]);
    expect(gone.items).toEqual([]);
    await t.app.inject({ method: 'DELETE', url: '/api/search/recent', headers: { cookie: t.sara } });
  });

  it('answers only signed-in people and slows a flood', async () => {
    expect((await t.app.inject({ method: 'GET', url: '/api/search?q=abc' })).statusCode).toBe(401);
    const codes = (await Promise.all(Array.from({ length: 40 }, () => t.get('/api/search?q=zzzzqq', t.leena)))).map((r) => r.statusCode);
    expect(codes).toContain(429);
    expect(codes).toContain(200);
  });
});
