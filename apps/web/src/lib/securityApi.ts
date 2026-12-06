import { apiFetch } from './apiClient';

/** An answer the server refused, with the short code the screens act on (MFA_FRESH_REQUIRED, MFA_LOCKED, ...) */
export class SecError extends Error {
  constructor(message: string, public code: string | null, public data: Record<string, unknown>) { super(message); }
}

export async function secApi<T>(url: string, method = 'GET', body?: unknown): Promise<T> {
  const res = await apiFetch(url, {
    method,
    headers: body === undefined ? undefined : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) throw new SecError(String(data.error ?? `Request failed (${res.status})`), typeof data.code === 'string' ? data.code : null, data);
  return data as T;
}

export interface MfaStatus {
  enabled: boolean;
  enrolledAt: string | null;
  lastUsedAt: string | null;
  lockedUntil: string | null;
  recoveryLeft: number;
  recoveryEnabled: boolean;
  requirement: 'required' | 'optional' | 'grace';
  graceEndsAt: string | null;
  canTurnOff: boolean;
  issuer: string;
  freshUntil: string | null;
  freshMinutes: number;
}
export interface MfaStart { mode: 'enrol' | 'change'; email: string; issuer: string; otpauthUrl: string; manualKey: string }
export interface MySession { id: string; ip: string | null; device: string; createdAt: string; lastSeenAt: string; current: boolean }
export interface SignInRow { at: string; ok: boolean; what: string; ip: string | null }
