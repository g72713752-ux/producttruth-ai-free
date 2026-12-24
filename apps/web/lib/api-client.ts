export function resolveApiBaseUrl(
  configuredApiUrl?: string,
  isBrowser = typeof window !== 'undefined',
): string {
  const configuredUrl = configuredApiUrl?.replace(/\/$/, '');
  if (!configuredUrl) return '/api/v1';

  const browserLoopbackUrl = /^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?=[:/]|$)/i;
  return isBrowser && browserLoopbackUrl.test(configuredUrl) ? '/api/v1' : configuredUrl;
}

const API_BASE = resolveApiBaseUrl(process.env.NEXT_PUBLIC_API_URL);
const CSRF_COOKIE = 'pt_csrf';
const SESSION_HINT_COOKIE = 'pt_session_hint';

export class ApiClientError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly errorCode: string,
    message: string,
  ) {
    super(message);
    this.name = 'ApiClientError';
  }
}

export function readCookie(name: string): string | null {
  if (typeof document === 'undefined') return null;
  for (const part of document.cookie.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    if (part.slice(0, idx).trim() !== name) continue;
    const raw = part.slice(idx + 1).trim();
    try {
      return decodeURIComponent(raw);
    } catch {
      return raw;
    }
  }
  return null;
}

/** Non-sensitive UI hint that a session cookie was issued; the auth cookie itself is httpOnly. */
export function hasSessionHint(): boolean {
  return readCookie(SESSION_HINT_COOKIE) === '1';
}

export function clearSessionHint(): void {
  if (typeof document === 'undefined') return;
  document.cookie = `${SESSION_HINT_COOKIE}=; Max-Age=0; Path=/; SameSite=Lax`;
}

let csrfRequest: Promise<string> | null = null;

export async function ensureCsrfToken(): Promise<string> {
  const existing = readCookie(CSRF_COOKIE);
  if (existing) return existing;
  if (!csrfRequest) {
    csrfRequest = fetch(`${API_BASE}/auth/csrf`, { credentials: 'include' })
      .then(async (res) => {
        if (!res.ok) throw new Error('Unable to initialize CSRF protection.');
        const data = (await res.json()) as { csrfToken?: string };
        const token = data.csrfToken ?? readCookie(CSRF_COOKIE);
        if (!token) throw new Error('CSRF token missing from server response.');
        return token;
      })
      .finally(() => {
        csrfRequest = null;
      });
  }
  return csrfRequest;
}

export async function apiFetch<T>(path: string, options: RequestInit = {}): Promise<T> {
  const headers = new Headers(options.headers);
  if (!headers.has('Content-Type') && options.body) {
    headers.set('Content-Type', 'application/json');
  }
  const method = (options.method ?? 'GET').toUpperCase();
  if (!['GET', 'HEAD', 'OPTIONS'].includes(method) && !headers.has('x-csrf-token')) {
    headers.set('x-csrf-token', await ensureCsrfToken());
  }

  const res = await fetch(`${API_BASE}${path}`, {
    ...options,
    headers,
    credentials: 'include',
  });

  if (!res.ok) {
    let errorCode = `HTTP_${res.status}`;
    let message = `Request failed with status ${res.status}`;
    try {
      const body = (await res.json()) as { errorCode?: string; message?: string };
      if (body.errorCode) errorCode = body.errorCode;
      if (body.message) message = body.message;
    } catch {
      // keep fallback
    }
    throw new ApiClientError(res.status, errorCode, message);
  }

  const data = await res.json();
  if (path.startsWith('/auth/local/') && !data?.user?.userId) {
    throw new Error(
      data?.confirmationRequired
        ? 'Check your inbox to confirm your email, then sign in.'
        : data?.message || 'No session received. Please try again.',
    );
  }
  return data as T;
}

export function getApiBaseUrl(): string {
  return API_BASE;
}
