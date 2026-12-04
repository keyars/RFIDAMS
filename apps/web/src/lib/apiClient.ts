/**
 * Centralized authenticated HTTP client for the Web Admin.
 *
 * Guarantees two invariants across the entire app:
 * 1. When a short-lived access cookie (15 min) expires while the user has a valid
 *    refresh token (including Remember Me 365-day sessions), a single deduplicated
 *    POST /api/auth/refresh rotates the token transparently and retries the request.
 * 2. When the session is genuinely expired or revoked (refresh returns 401), the client
 *    immediately logs out and broadcasts a session-expired event so AuthContext +
 *    RequireAuth land the user cleanly on /login?reason=session-expired instead of
 *    displaying an "Authentication required" error banner on the current page.
 */

export class SessionExpiredError extends Error {
  constructor() {
    super('Your session has expired. Please sign in again.');
    this.name = 'SessionExpiredError';
  }
}

type SessionExpiredListener = () => void;

const listeners = new Set<SessionExpiredListener>();
let refreshInFlight: Promise<boolean> | null = null;
let lastSuccessfulRefreshAt = 0;

export function onSessionExpired(listener: SessionExpiredListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function notifySessionExpired(): void {
  for (const listener of listeners) {
    try {
      listener();
    } catch {
      // Never let one subscriber break others
    }
  }
}

export function getLastRefreshTimestamp(): number {
  return lastSuccessfulRefreshAt;
}

/**
 * Serializes POST /api/auth/refresh so concurrent 401s or background timers
 * share one refresh request and never replay a rotated refresh token.
 */
export async function refreshAccessToken(): Promise<boolean> {
  if (refreshInFlight) {
    return refreshInFlight;
  }

  refreshInFlight = (async () => {
    try {
      const res = await fetch('/api/auth/refresh', {
        method: 'POST',
        credentials: 'include',
      });
      if (res.ok) {
        lastSuccessfulRefreshAt = Date.now();
        return true;
      }
      return false;
    } catch {
      return false;
    } finally {
      refreshInFlight = null;
    }
  })();

  return refreshInFlight;
}

/**
 * Authenticated fetch wrapper:
 * - Always sends HttpOnly session cookies (`credentials: 'include'`).
 * - On 401: silently refreshes once and retries.
 * - If still 401 (session expired/revoked): clears cookies via best-effort logout,
 *   notifies AuthContext to redirect to /login?reason=session-expired, and throws
 *   SessionExpiredError so callers never show an "Authentication required" banner.
 */
export async function apiFetch(
  input: RequestInfo | URL,
  init: RequestInit = {},
): Promise<Response> {
  const opts: RequestInit = {
    ...init,
    credentials: 'include',
  };

  let res = await fetch(input, opts);
  if (res.status !== 401) {
    return res;
  }

  const refreshed = await refreshAccessToken();
  if (refreshed) {
    res = await fetch(input, opts);
    if (res.status !== 401) {
      return res;
    }
  }

  // Session truly expired or revoked -> clear cookies & force redirect to Login
  void fetch('/api/auth/logout', { method: 'POST', credentials: 'include' }).catch(() => {});
  notifySessionExpired();
  throw new SessionExpiredError();
}
