import type { BrowserExtractionContext } from '../adapter.interface.js';
import {
  ExtractionValidator,
  type MarketplaceProductData,
} from '../../extraction/extraction.validator.js';
import { FLIPKART_SELECTORS } from './flipkart.selectors.js';

export class FlipkartProductExtractor {
  static async extract(context: BrowserExtractionContext): Promise<MarketplaceProductData> {
    const raw = await context.page.evaluate((selectors) => {
      const titleEl = document.querySelector(selectors.productTitle);
      const brandEl = document.querySelector(selectors.brand);
      const ratingEl = document.querySelector(selectors.averageRating);
      const countEl = document.querySelector(selectors.totalRatings);

      const ratingMatch = (ratingEl?.textContent ?? '').match(/(\d+(?:\.\d+)?)/);
      const avgRating = ratingMatch?.[1] ? Number.parseFloat(ratingMatch[1]) : null;

      return {
        title: (titleEl?.textContent ?? '').trim(),
        brand: (brandEl?.textContent ?? '').trim() || null,
        averageRating: avgRating && avgRating <= 5 ? avgRating : null,
        totalRatingsText: (countEl?.textContent ?? '').trim() || null,
      };
    }, FLIPKART_SELECTORS);

    return ExtractionValidator.validateProduct({
      externalProductId: context.resolved.externalProductId,
      title: raw.title || `Flipkart Product ${context.resolved.externalProductId}`,
      brand: raw.brand,
      category: 'electronics',
      averageRating: raw.averageRating,
      totalRatingsText: raw.totalRatingsText,
    });
  }
}
