import { signedHeaders } from './protocol';
import { useDevice } from '../device/deviceStore';

export class ApiError extends Error {
  constructor(public status: number, message: string, public code?: string, public extra: Record<string, unknown> = {}) { super(message); }
  get network() { return this.status === 0; }
}

type Options = { server: string; deviceId: string | null; token?: string | null; body?: unknown; timeoutMs?: number };

/** Encodes one query value. encodeURIComponent leaves ' ( ) ! * alone, but fetch may rewrite them, which would break the signed address. */
export const enc = (v: string | number) => encodeURIComponent(String(v)).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

/** Normalises what a person types or a QR holds into a base address without a trailing slash. */
export function cleanServer(input: string): string {
  const t = input.trim().replace(/\/+$/, '');
  return /^https?:\/\//i.test(t) ? t : `http://${t}`;
}

/** One signed call to /api/handheld/<path>. Errors come back as ApiError with the server's message. */
export async function handheldCall<T>(method: 'GET' | 'POST' | 'PUT' | 'PATCH', path: string, o: Options, _retried = false): Promise<T> {
  const full = `/api/handheld/${path}`;
  const body = o.body === undefined ? '' : JSON.stringify(o.body);
  const headers: Record<string, string> = { ...(await signedHeaders(method, full, body, o.deviceId)) };
  if (body) headers['content-type'] = 'application/json';
  if (o.token) headers.authorization = `Handheld ${o.token}`;
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), o.timeoutMs ?? 15000);
  let res: Response;
  try {
    res = await fetch(`${cleanServer(o.server)}${full}`, { method, headers, body: body || undefined, signal: ctl.signal });
  } catch {
    throw new ApiError(0, 'Cannot reach the server. Check the address and the Wi-Fi.');
  } finally {
    clearTimeout(timer);
  }
  const text = await res.text();
  let json: any = null;
  try { json = text ? JSON.parse(text) : null; } catch { /* not JSON */ }
  if (!res.ok) {
    const errMsg = json?.error ?? `The server answered ${res.status}.`;
    if (method === 'GET' && !_retried && res.status === 401 && /already received/i.test(String(errMsg))) {
      return handheldCall<T>(method, path, o, true);
    }
    if (res.status === 403 && (json?.code === 'device_disabled' || /disabled|wiped/i.test(String(errMsg)))) {
      void useDevice.getState().update({ status: /wiped/i.test(String(errMsg)) ? 'wiped' : 'disabled', disabledReason: errMsg }).catch(() => {});
    }
    throw new ApiError(res.status, errMsg, json?.code, json && typeof json === 'object' ? json : {});
  }
  return json as T;
}

/** A signed download of a file (photo or document), returned as base64 so it can be shown without writing to disk. */
export async function handheldFile(path: string, o: Omit<Options, 'body'>, _retried = false): Promise<{ mime: string; base64: string }> {
  const full = `/api/handheld/${path}`;
  const headers: Record<string, string> = { ...(await signedHeaders('GET', full, '', o.deviceId)) };
  if (o.token) headers.authorization = `Handheld ${o.token}`;
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), o.timeoutMs ?? 30000);
  try {
    const res = await fetch(`${cleanServer(o.server)}${full}`, { method: 'GET', headers, signal: ctl.signal });
    if (!res.ok) {
      let msg = `The server answered ${res.status}.`;
      try { msg = (await res.json())?.error ?? msg; } catch { /* not JSON */ }
      if (!_retried && res.status === 401 && /already received/i.test(String(msg))) {
        clearTimeout(timer);
        return handheldFile(path, o, true);
      }
      throw new ApiError(res.status, msg);
    }
    const bytes = new Uint8Array(await res.arrayBuffer());
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return { mime: res.headers.get('content-type') ?? 'application/octet-stream', base64: btoa(bin) };
  } catch (e) {
    if (e instanceof ApiError) throw e;
    throw new ApiError(0, 'Cannot reach the server. Check the address and the Wi-Fi.');
  } finally {
    clearTimeout(timer);
  }
}
