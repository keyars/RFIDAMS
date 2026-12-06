import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import { config } from './config.js';
import { pool } from './db.js';
import { AuditHttpError } from './lib/audit-engine.js';
import { HttpError } from './routes/handheld-tags.js';
import { registerAuthRoutes } from './routes/auth.js';
import { registerDashboardRoutes } from './routes/dashboard.js';
import { registerAssetImportRoutes } from './routes/asset-imports.js';
import { registerAssetRoutes } from './routes/assets.js';
import { registerLocationRoutes } from './routes/locations.js';
import { registerMasterRoutes } from './routes/masters.js';
import { registerTagRoutes } from './routes/tags.js';
import { registerHandheldTagRoutes } from './routes/handheld-tags.js';
import { registerAuditRoutes } from './routes/audits.js';
import { registerHandheldAuditRoutes } from './routes/handheld-audits.js';
import { registerHandheldSightingRoutes } from './routes/handheld-sightings.js';
import { registerMissingRoutes } from './routes/missing.js';
import { registerShellRoutes } from './routes/shell.js';
import { registerOperationsRoutes } from './routes/operations.js';
import { registerTransferRoutes } from './routes/transfers.js';
import { registerCheckoutRoutes } from './routes/checkouts.js';
import { registerMaintenanceRoutes } from './routes/maintenance.js';
import { registerDisposalRoutes } from './routes/disposals.js';
import { registerOperationsExportRoutes } from './routes/operations-export.js';
import { registerHandheldOperationRoutes } from './routes/handheld-operations.js';
import { registerReportRoutes } from './routes/reports.js';
import { registerDeviceRoutes } from './routes/devices.js';
import { registerDeviceReleaseRoutes } from './routes/device-releases.js';
import { registerHandheldDeviceRoutes } from './routes/handheld-device.js';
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
    if (err instanceof AuditHttpError || err instanceof HttpError) return reply.status(err.statusCode).send({ error: err.message });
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
  await registerDashboardRoutes(app);
  await registerAssetImportRoutes(app);
  await registerAssetRoutes(app);
  await registerLocationRoutes(app);
  await registerMasterRoutes(app);
  await registerTagRoutes(app);
  await registerHandheldTagRoutes(app);
  await registerAuditRoutes(app);
  await registerHandheldAuditRoutes(app);
  await registerHandheldSightingRoutes(app);
  await registerMissingRoutes(app);
  await registerShellRoutes(app);
  await registerOperationsRoutes(app);
  await registerTransferRoutes(app);
  await registerCheckoutRoutes(app);
  await registerMaintenanceRoutes(app);
  await registerDisposalRoutes(app);
  await registerOperationsExportRoutes(app);
  await registerHandheldOperationRoutes(app);
  await registerReportRoutes(app);
  await registerDeviceRoutes(app);
  await registerDeviceReleaseRoutes(app);
  await registerHandheldDeviceRoutes(app);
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
