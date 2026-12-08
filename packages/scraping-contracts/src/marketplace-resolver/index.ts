import type { ResolvedMarketplaceProduct } from '@producttruth/shared-contracts';
import { AmazonUrlParser } from './amazon.js';
import { CanonicalUrlBuilder, UnsupportedMarketplaceHandler } from './canonical.js';
import { FlipkartUrlParser } from './flipkart.js';
import { MarketplaceResolutionError } from './types.js';

export class MarketplaceResolver {
  static resolve(rawInput: string): ResolvedMarketplaceProduct {
    const trimmed = rawInput.trim();
    if (!trimmed) {
      throw new MarketplaceResolutionError('MALFORMED_URL', 'Product URL must not be empty.');
    }

    let parsed: URL;
    try {
      parsed = new URL(trimmed);
    } catch {
      throw new MarketplaceResolutionError(
        'MALFORMED_URL',
        'The provided product URL is malformed.',
      );
    }

    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      throw new MarketplaceResolutionError(
        'UNSAFE_URL_BLOCKED',
        `URL protocol "${parsed.protocol}" is not permitted.`,
      );
    }

    if (parsed.username || parsed.password) {
      throw new MarketplaceResolutionError(
        'UNSAFE_URL_BLOCKED',
        'URLs containing embedded credentials are not permitted.',
      );
    }

    if (parsed.port && parsed.port !== '443' && parsed.port !== '80') {
      throw new MarketplaceResolutionError(
        'UNSAFE_URL_BLOCKED',
        'Non-standard URL ports are not permitted.',
      );
    }

    const domainConfig = UnsupportedMarketplaceHandler.assertSupportedHost(parsed.hostname);

    if (domainConfig.marketplace === 'amazon') {
      const { externalProductId, variantHints } = AmazonUrlParser.parse(parsed);
      const canonicalUrl = CanonicalUrlBuilder.build({
        marketplace: 'amazon',
        canonicalHost: domainConfig.canonicalHost,
        externalProductId,
        variantHints,
      });

      return {
        marketplace: 'amazon',
        countryCode: domainConfig.countryCode,
        currency: domainConfig.currency,
        externalProductId,
        canonicalUrl,
        originalUrl: trimmed,
        variantHints,
      };
    }

    const { externalProductId, variantHints } = FlipkartUrlParser.parse(parsed);
    const canonicalUrl = CanonicalUrlBuilder.build({
      marketplace: 'flipkart',
      canonicalHost: domainConfig.canonicalHost,
      externalProductId,
      variantHints,
    });

    return {
      marketplace: 'flipkart',
      countryCode: domainConfig.countryCode,
      currency: domainConfig.currency,
      externalProductId,
      canonicalUrl,
      originalUrl: trimmed,
      variantHints,
    };
  }
}

export * from './types.js';
export * from './amazon.js';
export * from './flipkart.js';
export * from './canonical.js';
