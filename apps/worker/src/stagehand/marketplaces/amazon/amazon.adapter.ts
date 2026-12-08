import { AmazonUrlParser, ALLOWED_MARKETPLACE_DOMAINS } from '@producttruth/scraping-contracts';
import type { ResolvedMarketplaceProduct } from '@producttruth/shared-contracts';
import type { Page } from '@browserbasehq/stagehand';
import type { BrowserExtractionContext, MarketplaceBrowserAdapter } from '../adapter.interface.js';
import { AmazonNavigation } from './amazon.navigation.js';
import { AmazonPageDetector } from './amazon.page.detector.js';
import { AmazonPagination } from './amazon.pagination.js';
import { AmazonProductExtractor } from './amazon.product.extractor.js';
import { AmazonReviewExtractor } from './amazon.review.extractor.js';
import { AMAZON_SELECTORS_VERSION } from './amazon.selectors.js';

export class AmazonBrowserAdapter implements MarketplaceBrowserAdapter {
  readonly marketplace = 'amazon' as const;
  readonly adapterVersion = AMAZON_SELECTORS_VERSION;

  supportsUrl(url: URL): boolean {
    const config = ALLOWED_MARKETPLACE_DOMAINS[url.hostname.toLowerCase()];
    return config?.marketplace === 'amazon' || url.pathname.includes('/amazon/');
  }

  async resolveProductIdentity(url: URL): Promise<ResolvedMarketplaceProduct> {
    const domainCfg = ALLOWED_MARKETPLACE_DOMAINS[url.hostname.toLowerCase()];
    if (domainCfg?.marketplace === 'amazon') {
      const parsed = AmazonUrlParser.parse(url);
      return {
        marketplace: 'amazon',
        countryCode: domainCfg.countryCode,
        currency: domainCfg.currency,
        externalProductId: parsed.externalProductId,
        canonicalUrl: `https://${domainCfg.canonicalHost}/dp/${parsed.externalProductId}`,
        originalUrl: url.toString(),
        variantHints: parsed.variantHints,
      };
    }

    // Controlled local fixture URL identity extraction
    const parsed = AmazonUrlParser.parse(url);
    return {
      marketplace: 'amazon',
      countryCode: 'IN',
      currency: 'INR',
      externalProductId: parsed.externalProductId,
      canonicalUrl: url.toString(),
      originalUrl: url.toString(),
      variantHints: parsed.variantHints,
    };
  }

  async detectPageType(page: Page, httpStatus?: number | null) {
    return AmazonPageDetector.detect(page, httpStatus);
  }

  async buildReviewsPageUrl(context: BrowserExtractionContext): Promise<string | null> {
    return AmazonNavigation.discoverReviewsPageUrl(context);
  }

  async extractProduct(context: BrowserExtractionContext) {
    return AmazonProductExtractor.extract(context);
  }

  async extractReviewsDom(context: BrowserExtractionContext) {
    return AmazonReviewExtractor.extractDom(context);
  }

  async findNextPage(context: BrowserExtractionContext): Promise<string | null> {
    return AmazonPagination.findNextPageUrl(context);
  }
}
