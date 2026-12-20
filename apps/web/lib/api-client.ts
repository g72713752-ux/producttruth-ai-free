const API_BASE = process.env.NEXT_PUBLIC_API_URL?.replace(/\/$/, '') || '/api/v1';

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

export function getStoredToken(): string | null {
  if (typeof window === 'undefined') return null;
  return window.localStorage.getItem('pt_access_token');
}

export function setStoredToken(token: string | null): void {
  if (typeof window === 'undefined') return;
  if (token) {
    window.localStorage.setItem('pt_access_token', token);
  } else {
    window.localStorage.removeItem('pt_access_token');
  }
}

export const AUTH_SESSION_INVALID_EVENT = 'producttruth:auth-session-invalid';

export function invalidateStoredSession(): void {
  setStoredToken(null);
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event(AUTH_SESSION_INVALID_EVENT));
  }
}

export async function apiFetch<T>(
  path: string,
  options: RequestInit & { token?: string | null } = {},
): Promise<T> {
  const token = options.token ?? getStoredToken();
  const headers = new Headers(options.headers);
  if (!headers.has('Content-Type') && options.body) {
    headers.set('Content-Type', 'application/json');
  }
  if (token) {
    headers.set('Authorization', `Bearer ${token}`);
  }

  const res = await fetch(`${API_BASE}${path}`, {
    ...options,
    headers,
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
    if (res.status === 401 && token && !path.startsWith('/auth/local/')) {
      invalidateStoredSession();
    }
    throw new ApiClientError(res.status, errorCode, message);
  }

  const data = await res.json();
  if (path.startsWith('/auth/local/') && (!data?.accessToken || !data?.user?.userId)) {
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
