import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { AuditHttpError } from '../lib/audit-engine.js';
import { removeStoredFile } from '../lib/files.js';
import { idParam, parse } from '../lib/operations-http.js';
import { requireAuth, requirePermission } from '../middleware/auth.js';
import { buildDocument, createDownloadLink, createExport, deleteExport, exportBodySchema, listExports, redeemDownload, retryExport } from '../reports/exports.js';
import { createSaved, deleteSaved, deleteSchedule, listSaved, recipientChoices, savedBodySchema, saveSchedule, scheduleBodySchema, updateSaved } from '../reports/schedules.js';
import { catalogue, definition, detail, GROUPS, has, logReport, requireReport, rows, runForUser, subjects, summary } from '../reports/service.js';
import type { Row } from '../reports/types.js';
import { PDF_ROW_LIMIT } from '../reports/writers.js';

/** /api/reports. Access rules live in the services; every handler needs a signed-in user with report.read. */

const guard = { preHandler: [requireAuth, requirePermission('report.read')] };
const query = (request: FastifyRequest) => parse(z.record(z.string().max(40), z.string().max(400)), request.query);
const keyParam = (request: FastifyRequest) => (request.params as { key: string }).key;

export async function registerReportRoutes(app: FastifyInstance) {
  app.get('/api/reports', guard, async (request) => {
    const auth = request.auth!;
    const reports = await runForUser(auth, (c) => catalogue(c, auth));
    return {
      canExport: has(auth, 'report.export'),
      canSchedule: has(auth, 'report.schedule'),
      groups: GROUPS.map((g) => ({
        ...g,
        reports: reports.filter((r) => r.group_key === g.key).map((r) => ({ key: r.key, title: r.title, viewType: r.view_type, description: r.description })),
      })).filter((g) => g.reports.length > 0),
    };
  });

  // Exports ------------------------------------------------------------------
  app.get('/api/reports/exports', guard, async (request) => {
    const auth = request.auth!;
    return { exports: await runForUser(auth, (c) => listExports(c, auth)) };
  });

  app.post('/api/reports/exports/:id/link', guard, async (request) => {
    const auth = request.auth!;
    const id = idParam(request.params);
    return runForUser(auth, (c) => createDownloadLink(c, auth, request.ip, id));
  });

  app.post('/api/reports/exports/:id/retry', guard, async (request) => {
    await retryExport(request.auth!, idParam(request.params));
    return { ok: true };
  });

  app.delete('/api/reports/exports/:id', guard, async (request) => {
    const auth = request.auth!;
    const id = idParam(request.params);
    const key = await runForUser(auth, (c) => deleteExport(c, auth, request.ip, id));
    if (key) await removeStoredFile(key);
    return { ok: true };
  });

  app.get('/api/reports/downloads/:token', guard, async (request, reply) => {
    const auth = request.auth!;
    const { token } = parse(z.object({ token: z.string().regex(/^[A-Za-z0-9_-]{20,80}$/, 'Download link not found.') }), request.params);
    const file = await runForUser(auth, (c) => redeemDownload(c, auth, request.ip, token));
    const info = await stat(file.path).catch(() => null);
    if (!info) throw new AuditHttpError(404, 'The file is no longer available. Run the report again.');
    return reply
      .header('content-type', file.mime)
      .header('content-length', info.size)
      .header('content-disposition', `attachment; filename="${file.name}"`)
      .header('cache-control', 'no-store')
      .send(createReadStream(file.path));
  });

  // Saved and scheduled ------------------------------------------------------
  app.get('/api/reports/saved', guard, async (request) => {
    const auth = request.auth!;
    return { saved: await runForUser(auth, (c) => listSaved(c, auth)) };
  });

  app.post('/api/reports/saved', guard, async (request, reply) => {
    const auth = request.auth!;
    const body = parse(savedBodySchema, request.body);
    return reply.status(201).send(await runForUser(auth, (c) => createSaved(c, auth, request.ip, body)));
  });

  app.patch('/api/reports/saved/:id', guard, async (request) => {
    const auth = request.auth!;
    const id = idParam(request.params);
    const body = parse(savedBodySchema.partial(), request.body);
    // zod defaults must not overwrite fields that were not sent
    const sent = Object.fromEntries(Object.entries(body).filter(([k]) => k in ((request.body ?? {}) as object)));
    await runForUser(auth, (c) => updateSaved(c, auth, request.ip, id, sent));
    return { ok: true };
  });

  app.delete('/api/reports/saved/:id', guard, async (request) => {
    const auth = request.auth!;
    const id = idParam(request.params);
    await runForUser(auth, (c) => deleteSaved(c, auth, request.ip, id));
    return { ok: true };
  });

  app.put('/api/reports/saved/:id/schedule', guard, async (request) => {
    const auth = request.auth!;
    const id = idParam(request.params);
    const body = parse(scheduleBodySchema, request.body);
    return runForUser(auth, (c) => saveSchedule(c, auth, request.ip, id, body));
  });

  app.delete('/api/reports/saved/:id/schedule', guard, async (request) => {
    const auth = request.auth!;
    const id = idParam(request.params);
    await runForUser(auth, (c) => deleteSchedule(c, auth, request.ip, id));
    return { ok: true };
  });

  app.get('/api/reports/recipients', { preHandler: [requireAuth, requirePermission('report.read'), requirePermission('report.schedule')] }, async (request) => {
    const auth = request.auth!;
    return runForUser(auth, (c) => recipientChoices(c, auth));
  });

  // One report ---------------------------------------------------------------
  app.get('/api/reports/:key', guard, async (request) => {
    const auth = request.auth!;
    return runForUser(auth, (c) => definition(c, auth, keyParam(request), query(request).branch ?? ''));
  });

  app.get('/api/reports/:key/summary', guard, async (request) => {
    const auth = request.auth!;
    const q = query(request);
    return runForUser(auth, async (c) => {
      const { info, def } = await requireReport(c, auth, keyParam(request));
      // Opening a sensitive report is recorded; filter changes are not
      if (def.sensitive && q.opened === '1') await logReport(c, auth, request.ip, 'report.opened', `Opened ${info.title}`);
      return summary(c, auth, info.key, q);
    });
  });

  app.get('/api/reports/:key/rows', guard, async (request) => {
    const auth = request.auth!;
    return runForUser(auth, (c) => rows(c, auth, keyParam(request), query(request)));
  });

  app.get('/api/reports/:key/subjects', guard, async (request) => {
    const auth = request.auth!;
    return { options: await runForUser(auth, (c) => subjects(c, auth, keyParam(request), query(request))) };
  });

  app.get('/api/reports/:key/detail', guard, async (request) => {
    const auth = request.auth!;
    return runForUser(auth, (c) => detail(c, auth, keyParam(request), query(request)));
  });

  app.get('/api/reports/:key/print', guard, async (request) => {
    const auth = request.auth!;
    if (!has(auth, 'report.export')) throw new AuditHttpError(403, 'You do not have permission to print or export reports.');
    const q = query(request);
    return runForUser(
      auth,
      async (c) => {
        const { info, def } = await requireReport(c, auth, keyParam(request));
        if (info.key === 'asset_register' && !has(auth, 'asset.export')) throw new AuditHttpError(403, 'You do not have permission to export asset-level rows.');
        const { doc } = await buildDocument(c, auth, info, def, q, { includeRows: false });
        let list: { title: string; columns: unknown[]; rows: Row[]; more: boolean } | undefined;
        if (doc.list) {
          const printed: Row[] = [];
          const read = await doc.list.read(async (batch) => {
            printed.push(...batch);
          }, PDF_ROW_LIMIT + 1);
          list = { title: doc.list.title, columns: doc.list.columns, rows: printed.slice(0, PDF_ROW_LIMIT), more: read > PDF_ROW_LIMIT };
        }
        await logReport(c, auth, request.ip, 'report.printed', `Printed ${doc.title}`, { category: 'export' });
        return { ...doc, list };
      },
      30_000,
    );
  });

  app.post('/api/reports/:key/export', guard, async (request, reply) => {
    const body = parse(exportBodySchema, request.body);
    const out = await createExport(request.auth!, request.ip, keyParam(request), body);
    return reply.status(out.status === 'queued' ? 202 : 201).send(out);
  });
}
