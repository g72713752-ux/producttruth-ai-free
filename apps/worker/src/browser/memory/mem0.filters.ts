import type { Marketplace } from '@producttruth/shared-contracts';
import type { MemoryLifecycleState, MemoryType } from './mem0.types.js';

export const MEM0_APP_NAMESPACE = 'producttruth';

export function buildMem0AgentScope(marketplace: Marketplace, pageType?: string): string {
  const cleanMarket = marketplace === 'flipkart' ? 'flipkart' : 'amazon';
  if (pageType) {
    const cleanPage = pageType.replace(/[^A-Za-z0-9_-]/g, '_');
    return `${MEM0_APP_NAMESPACE}:scraping:${cleanMarket}:${cleanPage}`;
  }
  return `${MEM0_APP_NAMESPACE}:scraping:${cleanMarket}`;
}

export function buildMem0MetadataFilters(params: {
  marketplace: Marketplace;
  pageType?: string;
  memoryType?: MemoryType;
  verificationStatus?: MemoryLifecycleState;
  fieldName?: string;
}): Record<string, unknown> {
  const filters: Record<string, unknown> = {
    app: MEM0_APP_NAMESPACE,
    marketplace: params.marketplace,
  };
  if (params.pageType) {
    filters.pageType = params.pageType;
  }
  if (params.memoryType) {
    filters.memoryType = params.memoryType;
  }
  if (params.verificationStatus) {
    filters.verificationStatus = params.verificationStatus;
  }
  if (params.fieldName) {
    filters.fieldName = params.fieldName;
  }
  return filters;
}
