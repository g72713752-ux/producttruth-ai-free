import type { BrowserExtractionContext } from '../adapter.interface.js';
import {
  ExtractionValidator,
  type MarketplaceProductData,
} from '../../extraction/extraction.validator.js';
import { AMAZON_SELECTORS } from './amazon.selectors.js';

export class AmazonProductExtractor {
  static async extract(context: BrowserExtractionContext): Promise<MarketplaceProductData> {
    const raw = await context.page.evaluate((selectors) => {
      const titleEl = document.querySelector(selectors.productTitle);
      const brandEl = document.querySelector(selectors.brand);
      const ratingEl = document.querySelector(selectors.averageRating);
      const countEl = document.querySelector(selectors.totalRatings);

      const ratingMatch = (ratingEl?.textContent ?? '').match(/(\d+(?:\.\d+)?)\s*out of\s*5/i);
      const avgRating = ratingMatch?.[1] ? Number.parseFloat(ratingMatch[1]) : null;

      return {
        title: (titleEl?.textContent ?? '').trim(),
        brand: (brandEl?.textContent ?? '').replace(/^Visit the\s+|\s+Store$/gi, '').trim() || null,
        averageRating: avgRating,
        totalRatingsText: (countEl?.textContent ?? '').trim() || null,
      };
    }, AMAZON_SELECTORS);

    return ExtractionValidator.validateProduct({
      externalProductId: context.resolved.externalProductId,
      title: raw.title || `Amazon Product ${context.resolved.externalProductId}`,
      brand: raw.brand,
      category: 'electronics',
      averageRating: raw.averageRating,
      totalRatingsText: raw.totalRatingsText,
    });
  }
}
