import JSZip from 'jszip';
import type { PoolClient } from 'pg';
import { toCsvRow } from './csv.js';
import { writeFile } from 'node:fs/promises';
import { newGeneratedFile, registerGeneratedFile } from './files.js';

/** "Export all company data": one zip with a CSV per table. Secrets, hashes and tokens are never included. */

const TABLES = [
  'branches', 'locations', 'categories', 'sub_categories', 'manufacturers', 'models', 'vendors', 'gl_accounts', 'cost_centres', 'employees', 'assets',
  'roles', 'users', 'audit_plans', 'scan_sessions', 'audit_results', 'transfers', 'checkouts', 'maintenance_logs', 'disposals', 'missing_cases', 'watchlists', 'devices',
];
const SECRET = /hash|secret|token|password|pin_|mfa|_enc$|public_key|key_prefix|settings_override/i;

export async function buildCompanyExport(client: PoolClient, companyId: string, userId: string): Promise<{ fileId: string; rows: number; tables: number }> {
  const zip = new JSZip();
  let rows = 0;
  for (const t of TABLES) {
    const cols = (await client.query<{ column_name: string }>(`SELECT column_name FROM information_schema.columns WHERE table_schema = 'app' AND table_name = $1 ORDER BY ordinal_position`, [t])).rows
      .map((c) => c.column_name)
      .filter((c) => !SECRET.test(c));
    if (cols.length === 0) continue;
    const list = cols.map((c) => `"${c}"`).join(', ');
    const lines = [toCsvRow(cols)];
    const batch = 20_000;
    for (let offset = 0; offset < 600_000; offset += batch) {
      const r = await client.query(`SELECT ${list} FROM app.${t} ORDER BY ctid LIMIT ${batch} OFFSET ${offset}`);
      for (const row of r.rows) {
        lines.push(toCsvRow(cols.map((c) => { const v = (row as Record<string, unknown>)[c]; return v === null || v === undefined ? '' : v instanceof Date ? v.toISOString() : typeof v === 'object' ? JSON.stringify(v) : String(v); })));
      }
      rows += r.rows.length;
      if (r.rows.length < batch) break;
    }
    zip.file(`${t}.csv`, lines.join('\n'));
  }
  const data = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
  const g = await newGeneratedFile(companyId, 'zip');
  await writeFile(g.path, data);
  const f = await registerGeneratedFile(client, { companyId, userId, key: g.key, name: `company-data-${new Date().toISOString().slice(0, 10)}.zip`, mime: 'application/zip' });
  return { fileId: f.id, rows, tables: TABLES.length };
}
