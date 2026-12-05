import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import { config } from './config.js';
import { pool } from './db.js';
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

  return app;
}
