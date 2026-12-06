import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pool } from '../src/db.js';
import { operationsContext, type OperationsContext } from './operations-helpers.js';

/** Runs against the live dev database; the setting is put back at the end. */
describe('RFIDAMS public links', () => {
  let t: OperationsContext;
  let before: any;
  let companyCode: string;
  let asset: { id: string; code: string };
  let loc: { code: string };
  const put = (payload: object) => t.app.inject({ method: 'PUT', url: '/api/settings/public-links', headers: { cookie: t.sara }, payload });
  const pub = (path: string) => t.app.inject({ method: 'GET', url: `/api/public/${path}` }); // no cookie

  beforeAll(async () => {
    t = await operationsContext();
    before = (await t.get('/api/settings')).json();
    companyCode = before.company.code;
    const list = (await t.get('/api/assets?page=1&pageSize=5&view=all')).json();
    asset = { id: list.items[0].id, code: list.items[0].assetCode };
    loc = { code: (await pool.query(`SELECT code FROM app.locations WHERE location_tag_qr IS NOT NULL LIMIT 1`)).rows[0].code };
  }, 90_000);

  afterAll(async () => {
    const now = (await t.get('/api/settings')).json();
    await put({ ...before.publicLinks, version: now.publicLinks.version });
  });

  it('opens an asset and a location without signing in, showing only harmless facts', async () => {
    const a = await pub(`${companyCode}/AST/${encodeURIComponent(asset.code)}`);
    expect(a.statusCode, a.body).toBe(200);
    const body = a.json();
    expect(body.profile.kind).toBe('asset');
    expect(body.profile.code).toBe(asset.code);
    const text = a.body.toLowerCase();
    for (const secret of ['"cost"', 'serial', 'custodian', 'vendor', 'book_value', 'barcode', '"id"']) expect(text, secret).not.toContain(secret);
    const l = await pub(`${companyCode.toLowerCase()}/loc/${encodeURIComponent(loc.code.toLowerCase())}`);
    expect(l.statusCode, l.body).toBe(200);
    expect(l.json().profile).toMatchObject({ kind: 'location', code: loc.code });
  });

  it('gives the same 404 for an unknown company, kind or code', async () => {
    for (const p of [`NOPE/AST/${asset.code}`, `${companyCode}/XYZ/${asset.code}`, `${companyCode}/AST/does-not-exist`, `${companyCode}/LOC/does-not-exist`]) {
      const r = await pub(p);
      expect(r.statusCode, p).toBe(404);
      expect(r.json()).toEqual({ error: 'This page is not available.' });
    }
  });

  it('switching public links off closes the pages and puts the plain value back in the QR', async () => {
    const cur = (await t.get('/api/settings')).json().publicLinks;
    const bad = await put({ ...cur, baseUrl: 'not a url' });
    expect(bad.statusCode).toBe(400);
    const on = (await put({ ...cur, enabled: true, baseUrl: 'https://assets.example.test/', contactNote: 'Call the front desk' })).json();
    const lab = (await t.get(`/api/assets/${asset.id}/label`)).json();
    expect(lab.qrIsLink).toBe(true);
    expect(lab.label.qrValue).toBe(`https://assets.example.test/q/${encodeURIComponent(companyCode)}/AST/${encodeURIComponent(asset.code)}`);
    expect(lab.label.zpl ?? lab.label.zplNote).toBeTruthy();
    if (lab.label.zpl) expect(lab.label.zpl).toContain(lab.label.qrValue);
    expect((await pub(`${companyCode}/AST/${encodeURIComponent(asset.code)}`)).json().company.note).toBe('Call the front desk');
    const detail = (await t.get(`/api/locations/${encodeURIComponent(loc.code)}`)).json();
    expect(detail.locationTag.qrPayload).toBe(`https://assets.example.test/q/${encodeURIComponent(companyCode)}/LOC/${encodeURIComponent(loc.code)}`);

    const off = (await put({ ...on, enabled: false })).json();
    expect(off.enabled).toBe(false);
    expect((await pub(`${companyCode}/AST/${encodeURIComponent(asset.code)}`)).statusCode).toBe(404);
    expect((await pub(`${companyCode}/LOC/${encodeURIComponent(loc.code)}`)).statusCode).toBe(404);
    const lab2 = (await t.get(`/api/assets/${asset.id}/label`)).json();
    expect(lab2.qrIsLink).toBe(false);
    expect(lab2.label.qrValue).not.toContain('http');
    const detail2 = (await t.get(`/api/locations/${encodeURIComponent(loc.code)}`)).json();
    expect(detail2.locationTag.qrPayload).toBe(detail2.locationTag.qr);
    // the change is in the history
    const hist = (await t.get('/api/settings/history')).json();
    expect(hist.rows.some((r: { section: string }) => r.section === 'public_links')).toBe(true);
  });

  it('describes the asset label by tag format and records a print', async () => {
    const lab = (await t.get(`/api/assets/${asset.id}/label`)).json();
    expect(lab.tagTypes.length).toBeGreaterThan(0);
    const other = lab.tagTypes.find((x: { id: string }) => x.id !== lab.selectedTagTypeId) ?? lab.tagTypes[0];
    const pick = (await t.get(`/api/assets/${asset.id}/label?tagTypeId=${other.id}`)).json();
    expect(pick.selectedTagTypeId).toBe(other.id);
    expect(pick.label.widthMm).toBe(other.widthMm);
    const logged = await t.app.inject({ method: 'POST', url: `/api/assets/${asset.id}/label/printed`, headers: { cookie: t.sara }, payload: { method: 'browser' } });
    expect(logged.statusCode, logged.body).toBe(200);
    expect((await t.app.inject({ method: 'POST', url: `/api/assets/${asset.id}/label/printed`, headers: { cookie: t.sara }, payload: { method: 'x' } })).statusCode).toBe(400);
    expect((await t.get('/api/assets/not-an-id/label')).statusCode).toBe(404);
  });
});
