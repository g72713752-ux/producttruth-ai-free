import { isIP } from 'node:net';
import {
  ALLOWED_MARKETPLACE_DOMAINS,
  MarketplaceResolutionError,
} from '@producttruth/scraping-contracts';

export interface UrlValidationOptions {
  allowedFixtureOrigin?: string;
}

function isPrivateOrReservedIp(host: string): boolean {
  const clean = host.replace(/^\[|\]$/g, '');
  const ipVersion = isIP(clean);
  if (ipVersion === 0) return false;

  if (ipVersion === 4) {
    const parts = clean.split('.').map((n) => Number.parseInt(n, 10));
    const [a = 0, b = 0] = parts;
    if (a === 10 || a === 127 || a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    return false;
  }

  const lower = clean.toLowerCase();
  return (
    lower === '::1' ||
    lower === '::' ||
    lower.startsWith('fc') ||
    lower.startsWith('fd') ||
    lower.startsWith('fe80:')
  );
}

export class UrlGuard {
  static validateNavigationTarget(rawUrl: string, options: UrlValidationOptions = {}): URL {
    let parsed: URL;
    try {
      parsed = new URL(rawUrl.trim());
    } catch {
      throw new MarketplaceResolutionError('MALFORMED_URL', `Malformed navigation URL: ${rawUrl}`);
    }

    if (parsed.username || parsed.password) {
      throw new MarketplaceResolutionError(
        'UNSAFE_URL_BLOCKED',
        'Navigation URLs containing credentials are strictly blocked.',
      );
    }

    // Explicitly permit only the controlled local fixture server origin in fixture test mode
    if (options.allowedFixtureOrigin && parsed.origin === options.allowedFixtureOrigin) {
      return parsed;
    }

    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      throw new MarketplaceResolutionError(
        'UNSAFE_URL_BLOCKED',
        `Unsafe URL scheme blocked: ${parsed.protocol}`,
      );
    }

    if (parsed.port && parsed.port !== '443' && parsed.port !== '80') {
      throw new MarketplaceResolutionError(
        'UNSAFE_URL_BLOCKED',
        `Non-standard port blocked: ${parsed.port}`,
      );
    }

    const hostname = parsed.hostname.toLowerCase();
    if (
      hostname === 'localhost' ||
      hostname.endsWith('.local') ||
      hostname.endsWith('.internal') ||
      hostname.endsWith('.localhost') ||
      isPrivateOrReservedIp(hostname)
    ) {
      throw new MarketplaceResolutionError(
        'UNSAFE_URL_BLOCKED',
        `Private/internal host navigation blocked: ${hostname}`,
      );
    }

    if (!ALLOWED_MARKETPLACE_DOMAINS[hostname]) {
      throw new MarketplaceResolutionError(
        'UNSUPPORTED_MARKETPLACE',
        `Host "${hostname}" is not in the permitted marketplace allowlist.`,
      );
    }

    return parsed;
  }
}
