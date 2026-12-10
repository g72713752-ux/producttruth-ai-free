import type { Page, Stagehand } from '@browserbasehq/stagehand';
import type { Marketplace, ResolvedMarketplaceProduct } from '@producttruth/shared-contracts';
import type {
  ExtractedReviewCandidate,
  MarketplaceProductData,
} from '../extraction/extraction.validator.js';
import type { ReviewExtractionEvidence } from '../extraction/extraction.evidence.js';
import type { UntrustedMemoryContext } from '../memory/mem0.types.js';
import type { MarketplacePageType } from '../security/page.access-detector.js';

export interface BrowserExtractionContext {
  page: Page;
  stagehand: Stagehand;
  resolved: ResolvedMarketplaceProduct;
  currentUrl: string;
  pageNumber: number;
  maxReviewsRemaining: number;
  pageTimeoutMs: number;
  allowStagehandFallback: boolean;
  allowedFixtureOrigin?: string;
  memoryContext?: UntrustedMemoryContext;
}

export interface VerifiedExtractedReview {
  candidate: ExtractedReviewCandidate;
  evidence: ReviewExtractionEvidence;
}

export interface ReviewExtractionPage {
  pageUrl: string;
  pageType: MarketplacePageType;
  pageFingerprint: string;
  extractionMethod: 'DOM_SELECTOR' | 'STAGEHAND_EXTRACT';
  strategyUsed?: 'approved_dom_selector' | 'memory_assisted_selector' | 'stagehand_observe_extract';
  usedMemoryIds?: string[];
  adapterVersion: string;
  extractionVersion: string;
  reviews: VerifiedExtractedReview[];
  invalidRecords: Array<{ index: number; reason: string }>;
  usedFallback: boolean;
  tokensUsed: number;
}

export interface MarketplaceBrowserAdapter {
  readonly marketplace: Marketplace;
  readonly adapterVersion: string;

  supportsUrl(url: URL): boolean;

  resolveProductIdentity(url: URL): Promise<ResolvedMarketplaceProduct>;

  detectPageType(
    page: Page,
    httpStatus?: number | null,
  ): Promise<{
    pageType: MarketplacePageType;
    blocked: boolean;
    reason?: string;
    evidence?: string[];
    title?: string;
    url?: string;
    httpStatus?: number | null;
  }>;

  buildReviewsPageUrl(context: BrowserExtractionContext): Promise<string | null>;

  extractProduct(context: BrowserExtractionContext): Promise<MarketplaceProductData>;

  extractReviewsDom(context: BrowserExtractionContext): Promise<{
    candidates: ExtractedReviewCandidate[];
    rawCardTexts: string[];
    pageTitle: string;
  }>;

  findNextPage(context: BrowserExtractionContext): Promise<string | null>;
}
