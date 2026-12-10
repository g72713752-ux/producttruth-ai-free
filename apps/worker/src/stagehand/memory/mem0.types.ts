import type { Marketplace } from '@producttruth/shared-contracts';
import type { MarketplacePageType } from '../security/page.access-detector.js';

export type MemoryType =
  'selector' | 'extraction_strategy' | 'failure' | 'recovery' | 'page_structure' | 'performance';

export type MemoryLifecycleState =
  'UNVERIFIED' | 'CANDIDATE' | 'TESTED' | 'VERIFIED' | 'ACTIVE' | 'REJECTED';

export interface ScrapingMemory {
  id: string;
  marketplace: Marketplace;
  pageType: string;
  memoryType: MemoryType;
  fieldName?: string;
  selector?: string;
  strategyName?: string;
  title: string;
  description: string;
  evidence: string[];
  sourceRunId: string;
  confidence: number;
  verificationStatus: MemoryLifecycleState;
  successCount: number;
  failureCount: number;
  extractionVersion?: string;
  similarity?: number;
  createdAt: string;
  updatedAt: string;
}

export interface ScrapingMemorySearchQuery {
  marketplace: Marketplace;
  pageType: MarketplacePageType | string;
  task: string;
  fields?: string[];
  memoryTypes?: MemoryType[];
  allowedStatuses?: MemoryLifecycleState[];
  minConfidence?: number;
  limit?: number;
}

export interface RankedScrapingMemory {
  memory: ScrapingMemory;
  rankScore: number;
  matchedFields: string[];
}

export interface MemorySelectorHint {
  memoryId: string;
  fieldName: string;
  selector: string;
  strategyName?: string;
  confidence: number;
  verificationStatus: MemoryLifecycleState;
  successCount: number;
}

export interface UntrustedMemoryContext {
  marketplace: Marketplace;
  pageType: string;
  retrievedAt: string;
  mem0Available: boolean;
  degradedReason?: string;
  selectorHints: MemorySelectorHint[];
  failureWarnings: Array<{
    memoryId: string;
    title: string;
    description: string;
    confidence: number;
  }>;
  rankedMemories: RankedScrapingMemory[];
}

export interface ScrapingOutcomeRecord {
  scrapingJobId: string;
  marketplace: Marketplace;
  pageType: MarketplacePageType | string;
  strategy:
    | 'approved_dom_selector'
    | 'memory_assisted_selector'
    | 'stagehand_observe_extract'
    | 'structural_fallback';
  extracted: number;
  validated: number;
  rejected: number;
  selectorFailures: number;
  extractionDurationMs: number;
  extractionVersion: string;
  verificationStatus: MemoryLifecycleState;
  usedMemoryIds: string[];
  verifiedSelectorsUsed?: Array<{
    fieldName: string;
    selector: string;
    matchedCount: number;
  }>;
  failureCategory?: string;
  failureReason?: string;
  evidence?: string[];
}

export interface MemoryCandidateInput {
  marketplace: Marketplace;
  pageType: string;
  memoryType: MemoryType;
  fieldName?: string;
  selector?: string;
  strategyName?: string;
  title: string;
  description: string;
  evidence: string[];
  sourceRunId: string;
  initialStatus?: MemoryLifecycleState;
  confidence?: number;
  extractionVersion?: string;
}

export interface MemoryUpdateAsyncPayload {
  type: 'scraping-memory-update';
  marketplace: Marketplace;
  sourceRunId: string;
  outcome: ScrapingOutcomeRecord;
  candidate?: MemoryCandidateInput;
}

export interface RawMem0SearchItem {
  id: string;
  memory: string;
  score?: number;
  metadata?: Record<string, unknown>;
  createdAt?: string;
  updatedAt?: string;
}

export interface RawMem0Client {
  add(
    messages: string | Array<{ role: string; content: string }>,
    options: {
      agentId: string;
      metadata?: Record<string, unknown>;
      infer?: boolean;
    },
  ): Promise<{ results: RawMem0SearchItem[] }>;
  search(
    query: string,
    options: {
      agentId?: string;
      topK?: number;
      filters?: Record<string, unknown>;
    },
  ): Promise<{ results: RawMem0SearchItem[] }>;
  getAll?(options: {
    agentId?: string;
    topK?: number;
    filters?: Record<string, unknown>;
  }): Promise<{ results: RawMem0SearchItem[] }>;
  update(
    memoryId: string,
    options: {
      text?: string;
      metadata?: Record<string, unknown>;
    },
  ): Promise<{ message: string }>;
  delete(memoryId: string): Promise<{ message: string }>;
  healthCheck(): Promise<{ healthy: boolean; message: string }>;
}
