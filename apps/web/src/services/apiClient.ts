/**
 * API client configured for localhost backend (default http://localhost:3000/api)
 * with clean fallback to typed mock datasets matching docs/design/ sample data.
 */

const API_BASE =
  (import.meta.env.VITE_API_BASE_URL as string | undefined) ||
  'http://localhost:3000/api';

const USE_MOCKS = import.meta.env.VITE_USE_MOCKS !== 'false';

export interface ApiFetchOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  body?: unknown;
  branchId?: string;
  signal?: AbortSignal;
}

export async function apiRequest<T>(
  path: string,
  fallback: () => T,
  options: ApiFetchOptions = {},
): Promise<T> {
  if (USE_MOCKS) {
    return fallback();
  }

  const url = new URL(`${API_BASE}${path}`);
  if (options.branchId && options.branchId !== 'all') {
    url.searchParams.set('branch', options.branchId);
  }

  try {
    const res = await fetch(url.toString(), {
      method: options.method ?? 'GET',
      headers: {
        'Content-Type': 'application/json',
      },
      body: options.body ? JSON.stringify(options.body) : undefined,
      credentials: 'include',
      signal: options.signal,
    });

    if (!res.ok) {
      throw new Error(`API ${res.status}: ${res.statusText}`);
    }
    return (await res.json()) as T;
  } catch {
    return fallback();
  }
}
