import { ALLOWED_MARKETPLACE_DOMAINS, FlipkartUrlParser } from '@producttruth/scraping-contracts';
import type { ResolvedMarketplaceProduct } from '@producttruth/shared-contracts';
import type { Page } from '@browserbasehq/stagehand';
import type { BrowserExtractionContext, MarketplaceBrowserAdapter } from '../adapter.interface.js';
import { FlipkartNavigation } from './flipkart.navigation.js';
import { FlipkartPageDetector } from './flipkart.page.detector.js';
import { FlipkartPagination } from './flipkart.pagination.js';
import { FlipkartProductExtractor } from './flipkart.product.extractor.js';
import { FlipkartReviewExtractor } from './flipkart.review.extractor.js';
import { FLIPKART_SELECTORS_VERSION } from './flipkart.selectors.js';

export class FlipkartBrowserAdapter implements MarketplaceBrowserAdapter {
  readonly marketplace = 'flipkart' as const;
  readonly adapterVersion = FLIPKART_SELECTORS_VERSION;

  supportsUrl(url: URL): boolean {
    const config = ALLOWED_MARKETPLACE_DOMAINS[url.hostname.toLowerCase()];
    return config?.marketplace === 'flipkart' || url.pathname.includes('/flipkart/');
  }

  async resolveProductIdentity(url: URL): Promise<ResolvedMarketplaceProduct> {
    const domainCfg = ALLOWED_MARKETPLACE_DOMAINS[url.hostname.toLowerCase()];
    const parsed = FlipkartUrlParser.parse(url);
    if (domainCfg?.marketplace === 'flipkart') {
      return {
        marketplace: 'flipkart',
        countryCode: domainCfg.countryCode,
        currency: domainCfg.currency,
        externalProductId: parsed.externalProductId,
        canonicalUrl: `https://${domainCfg.canonicalHost}/product/p/${parsed.itemToken ?? 'item'}?pid=${parsed.externalProductId}`,
        originalUrl: url.toString(),
        variantHints: parsed.variantHints,
      };
    }

    return {
      marketplace: 'flipkart',
      countryCode: 'IN',
      currency: 'INR',
      externalProductId: parsed.externalProductId,
      canonicalUrl: url.toString(),
      originalUrl: url.toString(),
      variantHints: parsed.variantHints,
    };
  }

  async detectPageType(page: Page, httpStatus?: number | null) {
    return FlipkartPageDetector.detect(page, httpStatus);
  }

  async buildReviewsPageUrl(context: BrowserExtractionContext): Promise<string | null> {
    return FlipkartNavigation.discoverReviewsPageUrl(context);
  }

  async extractProduct(context: BrowserExtractionContext) {
    return FlipkartProductExtractor.extract(context);
  }

  async extractReviewsDom(context: BrowserExtractionContext) {
    return FlipkartReviewExtractor.extractDom(context);
  }

  async findNextPage(context: BrowserExtractionContext): Promise<string | null> {
    return FlipkartPagination.findNextPageUrl(context);
  }
}
