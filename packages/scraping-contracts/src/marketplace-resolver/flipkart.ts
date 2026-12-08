import { MarketplaceResolutionError } from './types.js';

const FLIPKART_ITM_PATTERN = /\/p\/(itm[a-zA-Z0-9]{8,24})(?:[/?#]|$)/i;
const FLIPKART_PID_PATTERN = /^[A-Z0-9]{10,24}$/;

export class FlipkartProductIdentifier {
  static extractFromUrl(url: URL): { externalProductId: string; itemToken?: string } {
    const pid = url.searchParams.get('pid')?.trim().toUpperCase();
    const itmMatch = url.pathname.match(FLIPKART_ITM_PATTERN);
    const itemToken = itmMatch?.[1];

    if (pid && FLIPKART_PID_PATTERN.test(pid)) {
      return { externalProductId: pid, itemToken };
    }

    if (itemToken) {
      return { externalProductId: itemToken.toLowerCase(), itemToken };
    }

    throw new MarketplaceResolutionError(
      'MISSING_PRODUCT_IDENTIFIER',
      'Could not extract a valid Flipkart product identifier (pid or /p/itm...) from the URL.',
    );
  }
}

export class FlipkartUrlParser {
  static parse(url: URL): {
    externalProductId: string;
    itemToken?: string;
    variantHints: Record<string, string>;
  } {
    if (url.pathname === '/' || url.pathname.startsWith('/search')) {
      throw new MarketplaceResolutionError(
        'UNSUPPORTED_PRODUCT_PAGE',
        'Flipkart search or home pages cannot be analyzed. Provide a direct product URL.',
      );
    }

    const { externalProductId, itemToken } = FlipkartProductIdentifier.extractFromUrl(url);
    const variantHints: Record<string, string> = {};
    const lid = url.searchParams.get('lid')?.trim();
    if (lid && /^[A-Z0-9]{10,32}$/i.test(lid)) {
      variantHints.lid = lid;
    }
    if (itemToken) {
      variantHints.itemToken = itemToken;
    }

    return { externalProductId, itemToken, variantHints };
  }
}
