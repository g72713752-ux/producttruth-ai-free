import { MarketplaceResolutionError } from './types.js';

const AMAZON_ASIN_PATTERNS = [
  /\/dp\/([A-Z0-9]{10})(?:[/?#]|$)/i,
  /\/gp\/product\/([A-Z0-9]{10})(?:[/?#]|$)/i,
  /\/gp\/aw\/d\/([A-Z0-9]{10})(?:[/?#]|$)/i,
  /\/product-reviews\/([A-Z0-9]{10})(?:[/?#]|$)/i,
  /\/exec\/obidos\/ASIN\/([A-Z0-9]{10})(?:[/?#]|$)/i,
];

export class AmazonProductIdentifier {
  static isValidAsin(value: string): boolean {
    return /^[A-Z0-9]{10}$/.test(value);
  }

  static extractFromUrl(url: URL): string {
    for (const pattern of AMAZON_ASIN_PATTERNS) {
      const match = url.pathname.match(pattern);
      if (match?.[1]) {
        const asin = match[1].toUpperCase();
        if (this.isValidAsin(asin)) {
          return asin;
        }
      }
    }

    throw new MarketplaceResolutionError(
      'MISSING_PRODUCT_IDENTIFIER',
      'Could not extract a valid 10-character Amazon ASIN from the product URL.',
    );
  }
}

export class AmazonUrlParser {
  static parse(url: URL): { externalProductId: string; variantHints: Record<string, string> } {
    if (
      url.pathname === '/' ||
      url.pathname.startsWith('/s') ||
      url.pathname.startsWith('/gp/bestsellers')
    ) {
      throw new MarketplaceResolutionError(
        'UNSUPPORTED_PRODUCT_PAGE',
        'Amazon search or category pages cannot be analyzed. Provide a direct product URL.',
      );
    }

    const externalProductId = AmazonProductIdentifier.extractFromUrl(url);
    const variantHints: Record<string, string> = {};
    const th = url.searchParams.get('th');
    const psc = url.searchParams.get('psc');
    if (th && /^[0-9]+$/.test(th)) {
      variantHints.th = th;
    }
    if (psc && /^[0-9]+$/.test(psc)) {
      variantHints.psc = psc;
    }

    return { externalProductId, variantHints };
  }
}
