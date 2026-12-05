import type { FastifyInstance } from 'fastify';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { withTenantContext } from '../db.js';
import { toCsvRow } from '../lib/csv.js';
import { logOps } from '../lib/operations-engine.js';
import { actorOf, parse, tenant } from '../lib/operations-http.js';
import { requireAuth, requirePermission, type AuthSessionContext } from '../middleware/auth.js';
import { listCheckouts, parseCheckoutQuery } from './checkouts.js';
import { listDisposals, parseDisposalQuery } from './disposals.js';
import { listMaintenance, parseMaintenanceQuery } from './maintenance.js';
import { listTransfers, parseTransferQuery } from './transfers.js';

/** CSV export of the Operations tabs. Follows the filters on screen; at most 5,000 rows. */

type Rows = unknown[][];
const day = (v: Date | string | null) => (v ? new Date(v).toISOString().slice(0, 10) : '');

const EXPORTS: Record<string, (client: PoolClient, auth: AuthSessionContext, query: Record<string, unknown>) => Promise<Rows>> = {
  transfers: async (client, auth, query) => {
    const q = parseTransferQuery(query);
    const { rows } = await listTransfers(client, auth, { ...q, page: 1, pageSize: 5000 });
    return [
      ['Transfer', 'From', 'To', 'Reason', 'Assets', 'Open discrepancies', 'Requested on', 'Requested by', 'Status'],
      ...rows.map((r) => [r.code, r.from, r.to, r.reason, r.assets, r.discrepancies, day(r.requestedAt), r.requestedBy, r.statusLabel]),
    ];
  },
  'check-outs': async (client, _auth, query) => {
    const { rows } = await listCheckouts(client, { ...parseCheckoutQuery(query), page: 1, pageSize: 5000 });
    return [
      ['Check-out', 'Asset', 'Name', 'Employee', 'Employee name', 'Department', 'Checked out', 'By', 'Signed', 'Due', 'Status'],
      ...rows.map((r) => [r.code, r.assetCode, r.assetName, r.employeeCode, r.employeeName, r.department, day(r.checkedOutAt), r.checkedOutBy, r.signed ? 'Yes' : 'No', day(r.dueAt), r.statusLabel]),
    ];
  },
  disposals: async (client, auth, query) => {
    const { rows } = await listDisposals(client, auth, { ...parseDisposalQuery(query), page: 1, pageSize: 5000 });
    return [
      ['Request', 'Branch', 'Requested on', 'Requested by', 'Asset count', 'Assets', 'Method', 'Book value', 'Sale value', 'Currency', 'Pickup date', 'Status'],
      ...rows.map((r) => [r.code, r.branch, day(r.requestedAt), r.requestedBy, r.assetCount, r.assets, r.methodLabel, r.bookValue, r.saleValue, r.currency, r.collectionDate, r.statusLabel]),
    ];
  },
  maintenance: async (client, _auth, query) => {
    const { rows } = await listMaintenance(client, { ...parseMaintenanceQuery(query), page: 1, pageSize: 5000 });
    return [
      ['Asset', 'Name', 'Schedule', 'Date', 'Done by', 'Status'],
      ...rows.map((r) => [r.assetCode, r.assetName, r.schedule, r.due, r.doneBy, r.statusLabel]),
    ];
  },
};

const tabSchema = z.object({ tab: z.enum(['transfers', 'check-outs', 'maintenance', 'disposals']) });

export async function registerOperationsExportRoutes(app: FastifyInstance) {
  app.get('/api/operations/export', { preHandler: [requireAuth, requirePermission('operation.read')] }, async (request, reply) => {
    const auth = request.auth!;
    const { tab } = parse(tabSchema, request.query);
    const rows = await withTenantContext(tenant(auth), async (client) => {
      const out = await EXPORTS[tab](client, auth, request.query as Record<string, unknown>);
      await logOps(client, actorOf(auth, request.ip), 'operations.exported', `Exported ${tab} (${out.length - 1} rows)`, { type: 'export', id: null, category: 'export' });
      return out;
    });
    return reply
      .header('content-type', 'text/csv; charset=utf-8')
      .header('content-disposition', `attachment; filename="${tab}-${new Date().toISOString().slice(0, 10)}.csv"`)
      .send(`﻿${rows.map(toCsvRow).join('\r\n')}`);
  });
}
