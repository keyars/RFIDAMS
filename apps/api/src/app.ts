import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import { config } from './config.js';
import { pool } from './db.js';
import { AuditHttpError } from './lib/audit-engine.js';
import { HttpError } from './routes/handheld-tags.js';
import { registerAuthRoutes } from './routes/auth.js';
import { registerTwoFactorRoutes } from './routes/two-factor.js';
import { registerDashboardRoutes } from './routes/dashboard.js';
import { forgetCompany, forgetEverything } from './lib/memo.js';
import { registerAssetImportRoutes } from './routes/asset-imports.js';
import { registerAssetRoutes } from './routes/assets.js';
import { registerLocationRoutes } from './routes/locations.js';
import { registerPublicRoutes } from './routes/public.js';
import { registerSearchRoutes } from './routes/search.js';
import { registerMasterRoutes } from './routes/masters.js';
import { registerTagRoutes, registerAssetLabelRoutes } from './routes/tags.js';
import { registerHandheldTagRoutes } from './routes/handheld-tags.js';
import { registerHandheldTaggingRoutes } from './routes/handheld-tagging.js';
import { registerAuditRoutes } from './routes/audits.js';
import { registerHandheldAuditRoutes } from './routes/handheld-audits.js';
import { registerHandheldSightingRoutes } from './routes/handheld-sightings.js';
import { registerMissingRoutes } from './routes/missing.js';
import { registerShellRoutes } from './routes/shell.js';
import { registerOperationsRoutes } from './routes/operations.js';
import { registerTransferRoutes } from './routes/transfers.js';
import { registerCheckoutRoutes } from './routes/checkouts.js';
import { registerPhase4HybridRoutes } from './routes/phase4-hybrid.js';
import { registerComplianceRoutes } from './routes/compliance.js';
import { registerUtilizationRoutes } from './routes/utilization.js';
import { registerPhaseH4Routes } from './routes/phase-h4.js';
import { registerMaintenanceRoutes } from './routes/maintenance.js';
import { registerDisposalRoutes } from './routes/disposals.js';
import { registerOperationsExportRoutes } from './routes/operations-export.js';
import { registerHandheldOperationRoutes } from './routes/handheld-operations.js';
import { registerReportRoutes } from './routes/reports.js';
import { registerDeviceRoutes } from './routes/devices.js';
import { registerDeviceReleaseRoutes } from './routes/device-releases.js';
import { registerHandheldDeviceRoutes } from './routes/handheld-device.js';
import { registerHandheldBranchRoutes } from './routes/handheld-branches.js';
import { registerHandheldSyncRoutes } from './routes/handheld-sync.js';
import { registerHandheldInventoryRoutes } from './routes/handheld-inventory.js';
import { registerHandheldScanRoutes } from './routes/handheld-scan.js';
import { registerHandheldScanV2Routes } from './routes/handheld-scan-v2.js';
import { registerHandheldDashboardRoutes } from './routes/handheld-dashboard.js';
import { registerUserRoutes } from './routes/users.js';
import { registerRoleRoutes } from './routes/roles.js';
import { registerInviteRoutes } from './routes/invites.js';
import { registerSettingsRoutes } from './routes/settings.js';
import { registerIntegrationRoutes } from './routes/integrations.js';
import { registerNotificationRoutes } from './routes/notifications.js';
import { registerActivityRoutes } from './routes/activity.js';
import { registerApiV1Routes } from './routes/apiv1.js';
import { captureHandheldBodies } from './middleware/handheld.js';

export async function buildApp() {
  const app = Fastify({
    logger: config.isProd ? true : { level: 'warn' },
    trustProxy: true,
    bodyLimit: 12 * 1024 * 1024, // 12 MB for CSV asset import payloads
  });

  await app.register(helmet, {
    contentSecurityPolicy: false,
  });

  await app.register(cors, {
    origin: [config.webOrigin, 'http://127.0.0.1:5173', 'http://localhost:5173'],
    credentials: true,
  });

  await app.register(cookie);
  captureHandheldBodies(app);

  // Rule errors thrown from any route keep their message in `error`, which the web app shows
  app.setErrorHandler((err, _request, reply) => {
    if (err instanceof AuditHttpError || err instanceof HttpError) return reply.status(err.statusCode).send({ error: err.message, ...(err instanceof AuditHttpError ? err.extra : {}) });
    const pg = err as { code?: string; constraint?: string };
    if (pg.code === '23505' && pg.constraint === 'operation_locks_one_per_asset') {
      return reply.status(409).send({ error: 'One of these assets is already in another operation. Refresh and select again.' });
    }
    return reply.send(err);
  });

  app.get('/api/health', async () => {
    const res = await pool.query<{ now: string }>('SELECT now()::text AS now');
    return { ok: true, dbTime: res.rows[0].now };
  });

  await registerAuthRoutes(app);
  await registerTwoFactorRoutes(app);
  await registerDashboardRoutes(app);
  // Anything written through the API makes the company's remembered counts stale: drop them (see lib/memo.ts)
  app.addHook('onResponse', async (request) => {
    // Handheld sync, sign-in and notification reads are frequent and change no counts people wait on: they rely on the short time limit instead
    const quiet = /^\/api\/(handheld|auth|notifications|search|dashboard\/layout)/.test(request.url);
    if (!quiet && request.method !== 'GET' && request.method !== 'HEAD' && request.method !== 'OPTIONS') {
      const company = request.auth?.companyId;
      if (company) forgetCompany(company);
      else forgetEverything();
    }
  });
  await registerAssetImportRoutes(app);
  await registerAssetRoutes(app);
  await registerLocationRoutes(app);
  await registerPublicRoutes(app);
  await registerSearchRoutes(app);
  await registerMasterRoutes(app);
  await registerTagRoutes(app);
  await registerAssetLabelRoutes(app);
  await registerHandheldTagRoutes(app);
  await registerHandheldTaggingRoutes(app);
  await registerAuditRoutes(app);
  await registerHandheldAuditRoutes(app);
  await registerHandheldSightingRoutes(app);
  await registerMissingRoutes(app);
  await registerShellRoutes(app);
  await registerOperationsRoutes(app);
  await registerTransferRoutes(app);
  await registerCheckoutRoutes(app);
  await registerPhase4HybridRoutes(app);
  await registerComplianceRoutes(app);
  await registerUtilizationRoutes(app);
  await registerPhaseH4Routes(app);
  await registerMaintenanceRoutes(app);
  await registerDisposalRoutes(app);
  await registerOperationsExportRoutes(app);
  await registerHandheldOperationRoutes(app);
  await registerReportRoutes(app);
  await registerDeviceRoutes(app);
  await registerDeviceReleaseRoutes(app);
  await registerHandheldDeviceRoutes(app);
  await registerHandheldBranchRoutes(app);
  await registerHandheldSyncRoutes(app);
  await registerHandheldInventoryRoutes(app);
  await registerHandheldScanRoutes(app);
  await registerHandheldScanV2Routes(app);
  await registerHandheldDashboardRoutes(app);
  await registerUserRoutes(app);
  await registerRoleRoutes(app);
  await registerInviteRoutes(app);
  await registerSettingsRoutes(app);
  await registerIntegrationRoutes(app);
  await registerApiV1Routes(app);
  await registerNotificationRoutes(app);
  await registerActivityRoutes(app);

  return app;
}
