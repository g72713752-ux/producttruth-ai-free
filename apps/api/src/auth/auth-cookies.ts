import { randomBytes, timingSafeEqual } from 'node:crypto';
import type { CookieOptions, Request, Response } from 'express';
import type { AppConfig } from '@producttruth/config';

export const SESSION_COOKIE = 'pt_session';
export const SESSION_HINT_COOKIE = 'pt_session_hint';
export const CSRF_COOKIE = 'pt_csrf';
export const CSRF_HEADER = 'x-csrf-token';
export const SESSION_MAX_AGE_MS = 60 * 60 * 1000;

export function parseCookies(header?: string): Record<string, string> {
  const result: Record<string, string> = {};
  if (!header) return result;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const name = part.slice(0, idx).trim();
    const raw = part.slice(idx + 1).trim();
    if (!name) continue;
    try {
      result[name] = decodeURIComponent(raw);
    } catch {
      result[name] = raw;
    }
  }
  return result;
}

export function isValidCsrfToken(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{20,200}$/.test(value);
}

export function generateCsrfToken(): string {
  return randomBytes(32).toString('base64url');
}

export function timingSafeEqualStrings(a: string, b: string): boolean {
  const left = Buffer.from(a, 'utf8');
  const right = Buffer.from(b, 'utf8');
  return left.length === right.length && timingSafeEqual(left, right);
}

export function shouldUseSecureCookies(req: Request, config: AppConfig): boolean {
  if (config.NODE_ENV === 'production' || config.APP_ENV === 'production') return true;
  const forwardedProto = req.headers['x-forwarded-proto'];
  const proto = Array.isArray(forwardedProto) ? forwardedProto[0] : forwardedProto;
  if (typeof proto === 'string' && proto.split(',')[0]?.trim().toLowerCase() === 'https') {
    return true;
  }
  return req.secure === true;
}

function baseCookieOptions(req: Request, config: AppConfig): CookieOptions {
  return {
    secure: shouldUseSecureCookies(req, config),
    sameSite: 'lax',
    path: '/',
  };
}

export function setCsrfCookie(
  req: Request,
  res: Response,
  config: AppConfig,
  token?: string,
): string {
  const existing = token ?? parseCookies(req.headers.cookie)[CSRF_COOKIE];
  const csrfToken = isValidCsrfToken(existing) ? existing : generateCsrfToken();
  res.cookie(CSRF_COOKIE, csrfToken, {
    ...baseCookieOptions(req, config),
    httpOnly: false,
    maxAge: SESSION_MAX_AGE_MS,
  });
  return csrfToken;
}

export function setSessionCookies(
  req: Request,
  res: Response,
  config: AppConfig,
  accessToken: string,
): string {
  const options = baseCookieOptions(req, config);
  res.cookie(SESSION_COOKIE, accessToken, {
    ...options,
    httpOnly: true,
    maxAge: SESSION_MAX_AGE_MS,
  });
  res.cookie(SESSION_HINT_COOKIE, '1', {
    ...options,
    httpOnly: false,
    maxAge: SESSION_MAX_AGE_MS,
  });
  const existingCsrf = parseCookies(req.headers.cookie)[CSRF_COOKIE];
  return setCsrfCookie(req, res, config, existingCsrf);
}

export function clearSessionCookies(req: Request, res: Response, config: AppConfig): void {
  const options = baseCookieOptions(req, config);
  res.clearCookie(SESSION_COOKIE, { ...options, httpOnly: true });
  res.clearCookie(SESSION_HINT_COOKIE, { ...options, httpOnly: false });
  res.clearCookie(CSRF_COOKIE, { ...options, httpOnly: false });
}
