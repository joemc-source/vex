export class ApiError extends Error {
  status: number;
  details?: unknown;

  constructor(message: string, status: number, details?: unknown) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.details = details;
  }
}

type UnauthorizedListener = () => void;
const unauthorizedListeners = new Set<UnauthorizedListener>();

export function onUnauthorized(listener: UnauthorizedListener): () => void {
  unauthorizedListeners.add(listener);
  return () => {
    unauthorizedListeners.delete(listener);
  };
}

function isLoginUrl(url: string): boolean {
  const pathname = url.split('?')[0].split('#')[0];
  return pathname === '/api/auth/login' || pathname.endsWith('/api/auth/login');
}

export async function apiFetch<T = unknown>(
  url: string,
  init: RequestInit = {}
): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.body && !(init.body instanceof FormData) && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const res = await fetch(url, {
    ...init,
    headers,
    credentials: 'include',
  });

  const text = await res.text();
  let parsed: Record<string, unknown> | null = null;
  try {
    parsed = text ? (JSON.parse(text) as Record<string, unknown>) : null;
  } catch {
    parsed = null;
  }

  if (!res.ok) {
    if (res.status === 401 && !isLoginUrl(url)) {
      for (const listener of Array.from(unauthorizedListeners)) {
        try {
          listener();
        } catch {
          // Ignore listener errors so ApiError still propagates
        }
      }
    }
    const msg =
      (parsed?.error as string) ||
      (parsed?.message as string) ||
      res.statusText ||
      `Request failed (${res.status})`;
    throw new ApiError(msg, res.status, parsed?.details);
  }

  return parsed as T;
}

export async function pveGet<T = unknown>(
  clusterId: string,
  pvePath: string,
  query?: Record<string, string | number | boolean | undefined>
): Promise<T> {
  const clean = pvePath.startsWith('/') ? pvePath : `/${pvePath}`;
  const params = new URLSearchParams();
  if (query) {
    for (const [k, v] of Object.entries(query)) {
      if (v !== undefined && v !== null && v !== '') {
        params.append(k, String(v));
      }
    }
  }
  const qs = params.toString();
  const res = await apiFetch<{ data: T }>(
    `/api/pve/${encodeURIComponent(clusterId)}${clean}${qs ? `?${qs}` : ''}`
  );
  return res.data;
}

export async function pveMutate<T = unknown>(
  clusterId: string,
  method: 'POST' | 'PUT' | 'DELETE',
  pvePath: string,
  body?: Record<string, unknown>
): Promise<T> {
  const clean = pvePath.startsWith('/') ? pvePath : `/${pvePath}`;
  const res = await apiFetch<{ data: T }>(
    `/api/pve/${encodeURIComponent(clusterId)}${clean}`,
    {
      method,
      body: method === 'DELETE' && !body ? undefined : JSON.stringify(body ?? {}),
    }
  );
  return res.data;
}
