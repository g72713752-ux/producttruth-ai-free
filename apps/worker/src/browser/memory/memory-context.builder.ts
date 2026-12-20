import type { Marketplace } from '@producttruth/shared-contracts';
import type { MarketplacePageType } from '../security/page.access-detector.js';
import { isSafeCssSelectorSyntax } from './mem0.normalizer.js';
import type {
  MemorySelectorHint,
  RankedScrapingMemory,
  UntrustedMemoryContext,
} from './mem0.types.js';

export class MemoryContextBuilder {
  /**
   * Builds bounded, structured extraction hints from verified Mem0 memories.
   * Only TESTED / VERIFIED / ACTIVE memories with valid CSS selector syntax become
   * selector hints; low-confidence candidates and rejected memories never override DOM selectors.
   */
  static build(params: {
    marketplace: Marketplace;
    pageType: MarketplacePageType | string;
    ranked: RankedScrapingMemory[];
    mem0Available: boolean;
    degradedReason?: string;
    minHintConfidence?: number;
  }): UntrustedMemoryContext {
    const minConf = params.minHintConfidence ?? 0.55;
    const selectorHints: MemorySelectorHint[] = [];
    const failureWarnings: UntrustedMemoryContext['failureWarnings'] = [];
    const seenSelectors = new Set<string>();

    for (const item of params.ranked) {
      const mem = item.memory;
      if (mem.marketplace !== params.marketplace) continue;
      if (mem.verificationStatus === 'REJECTED') continue;

      if (
        mem.memoryType === 'selector' &&
        mem.selector &&
        mem.fieldName &&
        mem.confidence >= minConf &&
        (mem.verificationStatus === 'ACTIVE' ||
          mem.verificationStatus === 'VERIFIED' ||
          mem.verificationStatus === 'TESTED') &&
        isSafeCssSelectorSyntax(mem.selector)
      ) {
        const key = `${mem.fieldName}:${mem.selector}`;
        if (!seenSelectors.has(key)) {
          seenSelectors.add(key);
          selectorHints.push({
            memoryId: mem.id,
            fieldName: mem.fieldName,
            selector: mem.selector,
            strategyName: mem.strategyName,
            confidence: mem.confidence,
            verificationStatus: mem.verificationStatus,
            successCount: mem.successCount,
          });
        }
      } else if (mem.memoryType === 'failure' && mem.confidence >= 0.5) {
        failureWarnings.push({
          memoryId: mem.id,
          title: mem.title,
          description: mem.description,
          confidence: mem.confidence,
        });
      }
    }

    return {
      marketplace: params.marketplace,
      pageType: String(params.pageType),
      retrievedAt: new Date().toISOString(),
      mem0Available: params.mem0Available,
      ...(params.degradedReason ? { degradedReason: params.degradedReason } : {}),
      selectorHints,
      failureWarnings,
      rankedMemories: params.ranked,
    };
  }
}
