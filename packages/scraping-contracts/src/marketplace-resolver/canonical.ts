import type { Marketplace } from '@producttruth/shared-contracts';
import { ALLOWED_MARKETPLACE_DOMAINS, MarketplaceResolutionError } from './types.js';

export class CanonicalUrlBuilder {
  static build(params: {
    marketplace: Marketplace;
    canonicalHost: string;
    externalProductId: string;
    variantHints?: Record<string, string>;
  }): string {
    if (params.marketplace === 'amazon') {
      const url = new URL(`https://${params.canonicalHost}/dp/${params.externalProductId}`);
      if (params.variantHints?.th) {
        url.searchParams.set('th', params.variantHints.th);
      }
      if (params.variantHints?.psc) {
        url.searchParams.set('psc', params.variantHints.psc);
      }
      return url.toString();
    }

    if (params.marketplace === 'flipkart') {
      const itemToken = params.variantHints?.itemToken;
      const basePath = itemToken
        ? `/product/p/${itemToken}`
        : `/product/p/itm${params.externalProductId}`;
      const url = new URL(`https://${params.canonicalHost}${basePath}`);
      if (/^[A-Z0-9]{10,24}$/.test(params.externalProductId)) {
        url.searchParams.set('pid', params.externalProductId);
      }
      if (params.variantHints?.lid) {
        url.searchParams.set('lid', params.variantHints.lid);
      }
      return url.toString();
    }

    throw new MarketplaceResolutionError(
      'UNSUPPORTED_MARKETPLACE',
      `Cannot build canonical URL for marketplace: ${params.marketplace}`,
    );
  }
}

export class UnsupportedMarketplaceHandler {
  static assertSupportedHost(hostname: string) {
    const normalized = hostname.toLowerCase();

    if (
      normalized === 'localhost' ||
      normalized.endsWith('.local') ||
      normalized.endsWith('.internal') ||
      normalized.endsWith('.localhost') ||
      /^\d{1,3}(\.\d{1,3}){3}$/.test(normalized) ||
      normalized.includes(':') ||
      /^\d+$/.test(normalized)
    ) {
      throw new MarketplaceResolutionError(
        'UNSAFE_URL_BLOCKED',
        'Private, localhost, and IP-based URLs are strictly blocked.',
      );
    }

    const config = ALLOWED_MARKETPLACE_DOMAINS[normalized];
    if (!config) {
      throw new MarketplaceResolutionError(
        'UNSUPPORTED_MARKETPLACE',
        `Unsupported marketplace host "${hostname}". Supported marketplaces: Amazon (amazon.in, amazon.com, amazon.co.uk) and Flipkart (flipkart.com).`,
      );
    }

    return config;
  }
}
