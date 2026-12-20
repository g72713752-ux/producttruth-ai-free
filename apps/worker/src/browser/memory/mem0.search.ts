import type { Mem0RuntimeConfig } from './mem0.config.js';
import { rankScrapingMemory } from './mem0.confidence.js';
import { buildMem0AgentScope, buildMem0MetadataFilters } from './mem0.filters.js';
import { normalizeRawMem0Item } from './mem0.normalizer.js';
import type { Mem0TelemetryController } from './mem0.telemetry.js';
import type {
  MemoryLifecycleState,
  RankedScrapingMemory,
  RawMem0Client,
  ScrapingMemorySearchQuery,
} from './mem0.types.js';

export class Mem0SearchService {
  constructor(
    private readonly client: RawMem0Client,
    private readonly runtime: Mem0RuntimeConfig,
    private readonly telemetry: Mem0TelemetryController,
  ) {}

  async searchRelevantMemories(query: ScrapingMemorySearchQuery): Promise<RankedScrapingMemory[]> {
    const agentId = buildMem0AgentScope(query.marketplace, query.pageType);
    const metadataFilters = buildMem0MetadataFilters({
      marketplace: query.marketplace,
      pageType: query.pageType,
    });
    const topK = Math.max(1, Math.min(20, query.limit ?? this.runtime.searchLimit));

    const rawResult = await this.telemetry.executeWithResilience({
      operation: 'search',
      timeoutMs: this.runtime.searchTimeoutMs,
      run: () =>
        this.client.search(query.task, {
          agentId,
          topK: topK * 2,
          filters: metadataFilters,
        }),
    });

    const allowedStates = new Set<MemoryLifecycleState>(
      query.allowedStatuses ?? ['ACTIVE', 'VERIFIED', 'TESTED', 'CANDIDATE'],
    );
    const allowedTypes = query.memoryTypes ? new Set(query.memoryTypes) : null;
    const minConfidence = query.minConfidence ?? 0.25;
    const targetFields = query.fields ?? ['title', 'text', 'rating', 'date', 'verifiedPurchase'];

    const ranked: RankedScrapingMemory[] = [];
    for (const item of rawResult.results) {
      const normalized = normalizeRawMem0Item(item, query.marketplace);
      if (!normalized) continue;
      if (normalized.verificationStatus === 'REJECTED') continue;
      if (!allowedStates.has(normalized.verificationStatus)) continue;
      if (allowedTypes && !allowedTypes.has(normalized.memoryType)) continue;
      if (normalized.confidence < minConfidence) continue;

      const { rankScore, matchedFields } = rankScrapingMemory({
        memory: normalized,
        targetMarketplace: query.marketplace,
        targetPageType: query.pageType,
        targetFields,
      });

      if (rankScore > 0) {
        ranked.push({
          memory: normalized,
          rankScore,
          matchedFields,
        });
      }
    }

    ranked.sort((a, b) => b.rankScore - a.rankScore);
    return ranked.slice(0, topK);
  }
}
