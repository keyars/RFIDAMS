import pg from 'pg';
import { config } from './config.js';

export const pool = new pg.Pool({
  connectionString: config.databaseUrl,
  max: 20,
});

export interface TenantDbContext {
  companyId: string;
  userId?: string;
  scopeAll: boolean;
  scopePaths?: string[];
}

/**
 * Runs a callback inside a transaction under the least-privilege `app_api` role
 * (NOBYPASSRLS). Used for pre-auth SECURITY DEFINER lookups.
 */
export async function withAppApi<T>(fn: (client: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SET LOCAL ROLE app_api');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Runs a callback inside a transaction under `app_api` with full RLS session context
 * (`app.company_id`, `app.user_id`, `app.scope_all`, `app.scope_paths`) set via SET LOCAL.
 */
export async function withTenantContext<T>(
  ctx: TenantDbContext,
  fn: (client: pg.PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SET LOCAL ROLE app_api');
    watchSlowQueries(client);
    (client as unknown as { tenant?: TenantDbContext }).tenant = ctx;
    await client.query(`SELECT set_config('app.company_id', $1, true)`, [ctx.companyId]);
    if (ctx.userId) {
      await client.query(`SELECT set_config('app.user_id', $1, true)`, [ctx.userId]);
    }
    await client.query(`SELECT set_config('app.scope_all', $1, true)`, [
      ctx.scopeAll ? 'true' : 'false',
    ]);
    await client.query(`SELECT set_config('app.scope_paths', $1, true)`, [
      (ctx.scopePaths ?? []).join(','),
    ]);
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

/** Statements slower than SLOW_QUERY_MS (default off) are printed with their time, so slow pages can be traced to a query. */
const SLOW_MS = Number(process.env.SLOW_QUERY_MS ?? 0);
function watchSlowQueries(client: pg.PoolClient) {
  if (!SLOW_MS || (client as unknown as { __watched?: boolean }).__watched) return;
  (client as unknown as { __watched?: boolean }).__watched = true;
  const original = client.query.bind(client) as (...a: unknown[]) => Promise<unknown>;
  (client as unknown as { query: unknown }).query = async (...args: unknown[]) => {
    const t = Date.now();
    try {
      return await original(...args);
    } finally {
      const ms = Date.now() - t;
      if (ms >= SLOW_MS) {
        const text = typeof args[0] === 'string' ? args[0] : (args[0] as { text?: string })?.text ?? '';
        console.warn(`SLOW ${ms} ms: ${text.replace(/\s+/g, ' ').slice(0, 200)}`);
      }
    }
  };
}
