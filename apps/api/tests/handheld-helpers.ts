import type { FastifyInstance, InjectOptions } from 'fastify';
import { adoptDevice, type DevHandheld } from '../src/handheld/dev.js';

/**
 * Tests describe a handheld call as `{ cookie, 'x-device-id' }`: which person, on which handheld.
 * This turns such a call into what the handheld really sends (signature and handheld token).
 * Returns a function that gives the handhelds their original keys back.
 */
export function signHandheldCalls(app: FastifyInstance): () => Promise<void> {
  const inject = app.inject.bind(app);
  const adopted = new Map<string, Promise<DevHandheld>>();
  const userOf = (cookie: string) => {
    const token = /rfid_access=([^;]+)/.exec(cookie)?.[1];
    return token ? (JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString()) as { uid: string }).uid : null;
  };

  (app as unknown as { inject: unknown }).inject = async (opts: InjectOptions & { url: string }) => {
    const headers = (opts.headers ?? {}) as Record<string, string>;
    const deviceId = headers['x-device-id'];
    const userId = userOf(headers.cookie ?? '');
    if (!opts.url.startsWith('/api/handheld/') || !deviceId || !userId || headers['x-device-signature']) return inject(opts);
    const key = `${deviceId}:${userId}`;
    // A handheld has one key at a time, so changing the person releases the earlier one
    for (const [k, h] of adopted) {
      if (k !== key && k.startsWith(`${deviceId}:`)) {
        await (await h).release();
        adopted.delete(k);
      }
    }
    if (!adopted.has(key)) adopted.set(key, adoptDevice(deviceId, userId));
    const handheld = await adopted.get(key)!;
    const method = (opts.method ?? 'GET') as string;
    const body = opts.payload === undefined ? '' : JSON.stringify(opts.payload);
    return inject({
      ...opts,
      payload: body || undefined,
      headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...handheld.headers(method, opts.url, body) },
    });
  };

  return async () => {
    for (const h of adopted.values()) await (await h).release();
    adopted.clear();
  };
}
