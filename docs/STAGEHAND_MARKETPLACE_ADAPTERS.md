# Marketplace Browser Adapters

## 1. Contract (`MarketplaceBrowserAdapter`)

Implemented independently for each marketplace under `apps/worker/src/stagehand/marketplaces/`:

- `AmazonBrowserAdapter` (`apps/worker/src/stagehand/marketplaces/amazon/`)
- `FlipkartBrowserAdapter` (`apps/worker/src/stagehand/marketplaces/flipkart/`)

Each adapter encapsulates:

- **Selectors** (`*.selectors.ts`): Versioned CSS/attribute hooks (`amazon.selectors.ts`, `flipkart.selectors.ts`).
- **Page Classification** (`*.page.detector.ts`): Delegates to `PageAccessDetector.classify(...)` plus marketplace-specific DOM checks (`PRODUCT_PAGE`, `REVIEW_PAGE`, `EMPTY_RESULTS`, `CAPTCHA`, `CONSENT_REQUIRED`, `LOGIN_REQUIRED`, `RATE_LIMITED`, `ACCESS_DENIED`).
- **Navigation & Pagination** (`*.navigation.ts`, `*.pagination.ts`): Safe same-origin / allowlisted next-page link discovery.
- **Product & Review Extraction** (`*.product.extractor.ts`, `*.review.extractor.ts`): Extracts title, brand, ratings, review IDs, verified purchase flags, helpful counts, dates, and variants.

## 2. Data Provenance

- Extracted review items carry `sourceUrl`, `extractionEvidence` (URL, page hash, raw evidence snippet hash, DOM selector / extraction method), and `isSample` flag.
- Marketplace adapters never store fake fallback data or bypass authentication/anti-bot gates.
