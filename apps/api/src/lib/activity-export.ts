import { createWriteStream } from 'node:fs';
import { once } from 'node:events';
import ExcelJS from 'exceljs';
import type { PoolClient } from 'pg';
import type { AuthSessionContext } from '../middleware/auth.js';
import { actionLabel, activityWhere, ACTOR_JOINS, actorOfRow, changesOf, MODULE_LABELS, humanize, ROW_COLUMNS, type ActivityDbRow, type ActivityFilters } from './activity.js';
import { escapeCsvCell } from './csv.js';
import { newGeneratedFile, registerGeneratedFile } from './files.js';

/** Exports of the activity log: CSV, Excel, or JSON that carries the chain so anyone can check it without our system. */

export const MAX_EXPORT_ROWS = 500_000;
export const CANONICAL_RULE =
  'hash = sha256( join("|", prevHash, companyId, seq, occurredAtCanonical, actorUserId or "", actorDeviceId or "", actorApiKeyId or "", category, module, action, entityType or "", entityId or "", summary, beforeText or "", afterText or "") ), written as lower-case hex. The first entry of a company has prevHash of 64 zeros.';

export interface ExportOptions { format: 'csv' | 'xlsx' | 'json'; includeChanges: boolean; includeIps: boolean }

type ProofRow = ActivityDbRow & { at_canon: string; before_text: string | null; after_text: string | null; company_id: string };

async function* batches(client: PoolClient, auth: AuthSessionContext, filters: ActivityFilters, size = 5000): AsyncGenerator<ProofRow[]> {
  const w = activityWhere(auth, filters);
  let last = '0';
  for (;;) {
    const args = [...w.args, last, size];
    const rows = (
      await client.query<ProofRow>(
        `SELECT ${ROW_COLUMNS}, al.company_id::text AS company_id,
                to_char(al.occurred_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS at_canon, al.before::text AS before_text, al.after::text AS after_text
           FROM app.activity_log al ${ACTOR_JOINS}
          WHERE ${w.sql} AND al.seq > $${w.args.length + 1}::bigint ORDER BY al.seq ASC LIMIT $${w.args.length + 2}`,
        args,
      )
    ).rows;
    if (rows.length === 0) return;
    yield rows;
    last = rows[rows.length - 1].seq;
    if (rows.length < size) return;
  }
}

export async function countForExport(client: PoolClient, auth: AuthSessionContext, filters: ActivityFilters): Promise<number> {
  const w = activityWhere(auth, filters);
  return (await client.query<{ n: number }>(`SELECT count(*)::int AS n FROM app.activity_log al WHERE ${w.sql}`, w.args)).rows[0].n;
}

const write = async (s: NodeJS.WritableStream, text: string) => { if (!s.write(text)) await once(s, 'drain'); };

export async function buildActivityExport(
  client: PoolClient,
  auth: { companyId: string; userId: string; auth: AuthSessionContext },
  filters: ActivityFilters,
  opts: ExportOptions,
): Promise<{ fileId: string; rows: number }> {
  const ext = opts.format;
  const g = await newGeneratedFile(auth.companyId, ext);
  let rows = 0;
  const when = new Date().toISOString();

  if (opts.format === 'json') {
    const out = createWriteStream(g.path);
    const check = (await client.query(`SELECT checked_at, ok, problem, from_seq::text, to_seq::text FROM app.activity_log_checks ORDER BY checked_at DESC LIMIT 1`)).rows[0] ?? null;
    const company = (await client.query<{ name: string }>(`SELECT name FROM app.companies LIMIT 1`)).rows[0]?.name ?? '';
    await write(out, `{"exportedAt":${JSON.stringify(when)},"company":${JSON.stringify(company)},"scope":${JSON.stringify(auth.auth.scopeAll ? 'all branches' : 'own branches only')},"filters":${JSON.stringify(filters)},` +
      `"proof":{"canonicalRule":${JSON.stringify(CANONICAL_RULE)},"completeContent":${opts.includeChanges},"note":${JSON.stringify(opts.includeChanges ? 'Every field of the rule is present, so each hash can be recomputed.' : 'Before and after values were left out by choice, so only the links between entries (prevHash, hash and gaps) can be checked, not the content.')},` +
      `"lastCheck":${JSON.stringify(check)}},"entries":[`);
    let first = true;
    for await (const batch of batches(client, auth.auth, filters)) {
      for (const r of batch) {
        const entry: Record<string, unknown> = {
          seq: Number(r.seq), occurredAt: r.at_canon, company: r.company_id, actorUserId: r.actor_user_id, actorDeviceId: r.actor_device_id, actorApiKeyId: r.actor_api_key_id,
          category: r.category, module: r.module, action: r.action, entityType: r.entity_type, entityId: r.entity_id, summary: r.summary,
          who: actorOfRow(r).name, branch: r.branch_name, prevHash: r.prev_hash, hash: r.hash,
        };
        if (opts.includeChanges) { entry.beforeText = r.before_text; entry.afterText = r.after_text; }
        if (opts.includeIps) { entry.ip = r.ip; }
        await write(out, (first ? '' : ',') + JSON.stringify(entry));
        first = false;
        rows++;
      }
    }
    await write(out, ']}');
    out.end();
    await once(out, 'finish');
  } else if (opts.format === 'csv') {
    const out = createWriteStream(g.path);
    const head = ['Event', 'When (UTC)', 'Who', 'Role', 'What happened', 'Area', 'Action', 'Record type', 'Record ID', 'Branch', ...(opts.includeIps ? ['From'] : []), ...(opts.includeChanges ? ['Changes'] : []), 'Previous hash', 'Hash'];
    await write(out, '﻿' + head.map(escapeCsvCell).join(',') + '\r\n');
    for await (const batch of batches(client, auth.auth, filters)) {
      let text = '';
      for (const r of batch) {
        const a = actorOfRow(r);
        const cells = [`EV-${r.seq}`, r.at_canon, a.name, a.role ?? '', r.summary, MODULE_LABELS[r.module] ?? humanize(r.module), actionLabel(r.action, r.module), r.entity_type ?? '', r.entity_id ?? '', r.branch_name ?? '',
          ...(opts.includeIps ? [r.actor_device_id ? `Handheld ${r.device_name ?? ''}`.trim() : r.ip ?? ''] : []),
          ...(opts.includeChanges ? [changesOf(r.before, r.after, 200).map((c) => `${c.field}: ${c.before} → ${c.after}`).join('; ')] : []),
          r.prev_hash, r.hash];
        text += cells.map(escapeCsvCell).join(',') + '\r\n';
        rows++;
      }
      await write(out, text);
    }
    out.end();
    await once(out, 'finish');
  } else {
    const book = new ExcelJS.stream.xlsx.WorkbookWriter({ filename: g.path, useStyles: true });
    const ws = book.addWorksheet('Activity log');
    const head = ['Event', 'When (UTC)', 'Who', 'Role', 'What happened', 'Area', 'Action', 'Record type', 'Record ID', 'Branch', ...(opts.includeIps ? ['From'] : []), ...(opts.includeChanges ? ['Changes'] : []), 'Previous hash', 'Hash'];
    ws.columns = head.map((h) => ({ width: h === 'What happened' || h === 'Changes' ? 60 : h.includes('hash') || h === 'Hash' ? 40 : 20 }));
    const hr = ws.addRow(head);
    hr.font = { bold: true };
    hr.commit();
    for await (const batch of batches(client, auth.auth, filters)) {
      for (const r of batch) {
        const a = actorOfRow(r);
        // Text is always written as a string cell, never as a formula
        ws.addRow([`EV-${r.seq}`, r.at_canon, a.name, a.role ?? '', r.summary, MODULE_LABELS[r.module] ?? humanize(r.module), actionLabel(r.action, r.module), r.entity_type ?? '', r.entity_id ?? '', r.branch_name ?? '',
          ...(opts.includeIps ? [r.actor_device_id ? `Handheld ${r.device_name ?? ''}`.trim() : r.ip ?? ''] : []),
          ...(opts.includeChanges ? [changesOf(r.before, r.after, 200).map((c) => `${c.field}: ${c.before} → ${c.after}`).join('; ')] : []),
          r.prev_hash, r.hash].map(String)).commit();
        rows++;
      }
    }
    ws.commit();
    await book.commit();
  }

  const mime = { csv: 'text/csv; charset=utf-8', json: 'application/json', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }[opts.format];
  const f = await registerGeneratedFile(client, { companyId: auth.companyId, userId: auth.userId, key: g.key, name: `activity-log-${when.slice(0, 10)}.${ext}`, mime });
  return { fileId: f.id, rows };
}
