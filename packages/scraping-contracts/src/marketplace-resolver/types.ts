import type { Marketplace } from '@producttruth/shared-contracts';

export interface MarketplaceDomainConfig {
  marketplace: Marketplace;
  countryCode: string;
  currency: string;
  canonicalHost: string;
}

export const ALLOWED_MARKETPLACE_DOMAINS: Readonly<Record<string, MarketplaceDomainConfig>> = {
  'amazon.in': {
    marketplace: 'amazon',
    countryCode: 'IN',
    currency: 'INR',
    canonicalHost: 'www.amazon.in',
  },
  'www.amazon.in': {
    marketplace: 'amazon',
    countryCode: 'IN',
    currency: 'INR',
    canonicalHost: 'www.amazon.in',
  },
  'amazon.com': {
    marketplace: 'amazon',
    countryCode: 'US',
    currency: 'USD',
    canonicalHost: 'www.amazon.com',
  },
  'www.amazon.com': {
    marketplace: 'amazon',
    countryCode: 'US',
    currency: 'USD',
    canonicalHost: 'www.amazon.com',
  },
  'amazon.co.uk': {
    marketplace: 'amazon',
    countryCode: 'GB',
    currency: 'GBP',
    canonicalHost: 'www.amazon.co.uk',
  },
  'www.amazon.co.uk': {
    marketplace: 'amazon',
    countryCode: 'GB',
    currency: 'GBP',
    canonicalHost: 'www.amazon.co.uk',
  },
  'flipkart.com': {
    marketplace: 'flipkart',
    countryCode: 'IN',
    currency: 'INR',
    canonicalHost: 'www.flipkart.com',
  },
  'www.flipkart.com': {
    marketplace: 'flipkart',
    countryCode: 'IN',
    currency: 'INR',
    canonicalHost: 'www.flipkart.com',
  },
};

export class MarketplaceResolutionError extends Error {
  constructor(
    public readonly errorCode:
      | 'MALFORMED_URL'
      | 'UNSAFE_URL_BLOCKED'
      | 'UNSUPPORTED_MARKETPLACE'
      | 'MISSING_PRODUCT_IDENTIFIER'
      | 'UNSUPPORTED_PRODUCT_PAGE',
    message: string,
  ) {
    super(message);
    this.name = 'MarketplaceResolutionError';
  }
}
