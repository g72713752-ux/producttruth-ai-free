import { isMetadataIpOrHost, isPrivateOrReservedAddress } from '@producttruth/hermes-browser';
import {
  ALLOWED_MARKETPLACE_DOMAINS,
  MarketplaceResolutionError,
} from '@producttruth/scraping-contracts';

export interface UrlValidationOptions {
  allowedFixtureOrigin?: string;
}

export class UrlGuard {
  static validateNavigationTarget(rawUrl: string, options: UrlValidationOptions = {}): URL {
    let parsed: URL;
    try {
      parsed = new URL(rawUrl.trim());
    } catch {
      throw new MarketplaceResolutionError('MALFORMED_URL', 'Malformed navigation URL.');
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
      isMetadataIpOrHost(hostname) ||
      isPrivateOrReservedAddress(hostname)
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
