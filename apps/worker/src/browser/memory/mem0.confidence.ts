import type { MemoryLifecycleState, ScrapingMemory } from './mem0.types.js';

const STATE_WEIGHT: Record<MemoryLifecycleState, number> = {
  ACTIVE: 1.0,
  VERIFIED: 0.9,
  TESTED: 0.7,
  CANDIDATE: 0.35,
  UNVERIFIED: 0.2,
  REJECTED: 0,
};

export function computeInitialConfidence(state: MemoryLifecycleState): number {
  switch (state) {
    case 'ACTIVE':
      return 0.9;
    case 'VERIFIED':
      return 0.8;
    case 'TESTED':
      return 0.65;
    case 'CANDIDATE':
      return 0.4;
    case 'REJECTED':
      return 0;
    default:
      return 0.25;
  }
}

export function adjustConfidenceOnOutcome(currentConfidence: number, succeeded: boolean): number {
  if (succeeded) {
    return Math.min(0.98, Math.round((currentConfidence + 0.15) * 1000) / 1000);
  }
  return Math.max(0.05, Math.round((currentConfidence - 0.25) * 1000) / 1000);
}

export function rankScrapingMemory(params: {
  memory: ScrapingMemory;
  targetMarketplace: string;
  targetPageType: string;
  targetFields: string[];
  nowMs?: number;
}): { rankScore: number; matchedFields: string[] } {
  const { memory, targetMarketplace, targetPageType, targetFields } = params;
  if (memory.verificationStatus === 'REJECTED' || memory.marketplace !== targetMarketplace) {
    return { rankScore: 0, matchedFields: [] };
  }

  const stateWeight = STATE_WEIGHT[memory.verificationStatus] ?? 0.2;
  const pageMatchBonus = memory.pageType === targetPageType ? 0.2 : 0;

  const matchedFields = targetFields.filter(
    (f) =>
      memory.fieldName?.toLowerCase() === f.toLowerCase() ||
      memory.description.toLowerCase().includes(f.toLowerCase()),
  );
  const fieldBonus = matchedFields.length > 0 ? 0.15 : 0;

  const totalAttempts = memory.successCount + memory.failureCount;
  const historicalRate = totalAttempts > 0 ? memory.successCount / totalAttempts : 0.5;
  const similarity = Math.max(0, Math.min(1, memory.similarity ?? 0.5));

  const nowMs = params.nowMs ?? Date.now();
  const ageDays = Math.max(
    0,
    (nowMs - Date.parse(memory.updatedAt || memory.createdAt || '')) / 86_400_000,
  );
  const recencyScore = Number.isFinite(ageDays)
    ? Math.max(0.3, 1 - Math.min(0.7, ageDays / 90))
    : 0.6;

  const rawScore =
    similarity * 0.25 +
    stateWeight * 0.3 +
    memory.confidence * 0.2 +
    historicalRate * 0.1 +
    recencyScore * 0.05 +
    pageMatchBonus +
    fieldBonus;

  return {
    rankScore: Math.round(rawScore * 10_000) / 10_000,
    matchedFields,
  };
}
