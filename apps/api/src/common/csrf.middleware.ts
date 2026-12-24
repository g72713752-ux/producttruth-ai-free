import { ForbiddenException, Injectable, NestMiddleware } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import {
  CSRF_COOKIE,
  CSRF_HEADER,
  SESSION_COOKIE,
  isValidCsrfToken,
  parseCookies,
  timingSafeEqualStrings,
} from '../auth/auth-cookies';
import { DataStoreService } from './data-store.service';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
const CSRF_EXEMPT_SUFFIXES = [
  '/auth/local/login',
  '/auth/local/signup',
  '/auth/guest',
  '/auth/recover',
  '/auth/reset-password',
  '/auth/csrf',
];

function firstHeaderValue(value: string | string[] | undefined): string | undefined {
  const raw = Array.isArray(value) ? value[0] : value;
  const first = raw?.split(',')[0]?.trim();
  return first || undefined;
}

function normalizedOrigin(value: string): string | null {
  try {
    const url = new URL(value.trim());
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.origin : null;
  } catch {
    return null;
  }
}

export function isAllowedRequestOrigin(
  req: Pick<Request, 'headers' | 'protocol' | 'secure'>,
  configuredOrigins: string,
): boolean {
  const rawOrigin = typeof req.headers.origin === 'string' ? req.headers.origin : undefined;
  if (!rawOrigin) return true;
  const origin = normalizedOrigin(rawOrigin);
  if (!origin) return false;

  const allowed = configuredOrigins
    .split(',')
    .map((entry) => normalizedOrigin(entry))
    .filter((entry): entry is string => Boolean(entry));
  if (allowed.includes(origin)) return true;

  // The single-server preview and reverse-proxied deployments serve the web app and
  // /api/v1 from the same public host. Trust the request's own host (and proxy headers)
  // so valid same-origin browser requests are not rejected merely because the deployment
  // hostname is not present in the static API_CORS_ORIGINS list.
  const host = (
    firstHeaderValue(req.headers['x-forwarded-host']) ?? firstHeaderValue(req.headers.host)
  )?.toLowerCase();
  if (!host) return false;
  const originUrl = new URL(origin);
  if (originUrl.host.toLowerCase() !== host) return false;

  const forwardedProto = firstHeaderValue(req.headers['x-forwarded-proto'])?.toLowerCase();
  if (forwardedProto) {
    return originUrl.protocol === `${forwardedProto}:`;
  }
  if (req.secure) return originUrl.protocol === 'https:';
  return originUrl.protocol === 'http:' || originUrl.protocol === 'https:';
}

@Injectable()
export class CsrfProtectionMiddleware implements NestMiddleware {
  constructor(private readonly store: DataStoreService) {}

  use(req: Request, _res: Response, next: NextFunction): void {
    const method = req.method.toUpperCase();
    if (SAFE_METHODS.has(method)) {
      next();
      return;
    }

    // Reject cross-origin state-changing requests when the browser supplied an Origin.
    if (!isAllowedRequestOrigin(req, this.store.config.API_CORS_ORIGINS)) {
      throw new ForbiddenException({
        errorCode: 'CSRF_ORIGIN_INVALID',
        message: 'Request origin is not allowed.',
      });
    }

    // Bearer-authenticated API clients are not ambient-credential requests.
    const authHeader = req.headers.authorization;
    if (typeof authHeader === 'string' && authHeader.startsWith('Bearer ')) {
      next();
      return;
    }

    const path = (req.originalUrl || req.url || '').split('?')[0] ?? '';
    if (CSRF_EXEMPT_SUFFIXES.some((suffix) => path === suffix || path.endsWith(suffix))) {
      next();
      return;
    }

    const cookies = parseCookies(req.headers.cookie);
    // No cookie session means there is no ambient auth to protect. Protected routes
    // still reject unauthenticated requests in AuthGuard.
    if (!cookies[SESSION_COOKIE]) {
      next();
      return;
    }

    const csrfCookie = cookies[CSRF_COOKIE];
    const headerValue = req.headers[CSRF_HEADER];
    const csrfHeader = Array.isArray(headerValue) ? headerValue[0] : headerValue;
    if (
      !isValidCsrfToken(csrfCookie) ||
      !isValidCsrfToken(csrfHeader) ||
      !timingSafeEqualStrings(csrfCookie, csrfHeader)
    ) {
      throw new ForbiddenException({
        errorCode: 'CSRF_INVALID',
        message: 'CSRF token is missing or invalid.',
      });
    }

    next();
  }
}
