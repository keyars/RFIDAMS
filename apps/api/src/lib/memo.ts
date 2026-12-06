/**
 * Short-lived answers for questions that are expensive to count and change slowly (register totals, facet counts).
 * Each answer belongs to one company and is thrown away when that company writes assets through the API,
 * and in any case after a short time, so changes made by other parts of the system show up soon.
 */
interface Entry { at: number; value: unknown }
const store = new Map<string, Map<string, Entry>>();
const MAX_PER_COMPANY = 400;

export async function memo<T>(companyId: string, key: string, ttlMs: number, compute: () => Promise<T>): Promise<T> {
  let mine = store.get(companyId);
  if (!mine) store.set(companyId, (mine = new Map()));
  const hit = mine.get(key);
  if (hit && Date.now() - hit.at < ttlMs) return hit.value as T;
  const value = await compute();
  if (mine.size >= MAX_PER_COMPANY) mine.clear();
  mine.set(key, { at: Date.now(), value });
  return value;
}

export const forgetCompany = (companyId: string) => { store.delete(companyId); };
export const forgetEverything = () => { store.clear(); };

/**
 * Runs a read-only SELECT through the short-lived answer store. The answer is kept per company and per person's scope,
 * so nobody is shown rows outside their own branches. Only for counts and totals that may be a few seconds old.
 */
export async function memoQuery<R extends Record<string, unknown> = Record<string, unknown>>(
  client: { query: (text: string, params?: unknown[]) => Promise<{ rows: unknown[] }>; tenant?: { companyId: string; userId?: string; scopeAll: boolean; scopePaths?: string[] } },
  text: string,
  params: unknown[] = [],
  ttlMs = 30_000,
): Promise<{ rows: R[] }> {
  const t = client.tenant;
  if (!t) return (await client.query(text, params)) as { rows: R[] };
  const key = `q|${t.userId ?? ''}|${t.scopeAll}|${(t.scopePaths ?? []).join(',')}|${text}|${JSON.stringify(params)}`;
  return memo(t.companyId, key, ttlMs, async () => (await client.query(text, params)) as { rows: R[] });
}
