export interface DurationMetricSummary {
  count: number;
  totalMs: number;
  avgMs: number;
  p95Ms: number;
  maxMs: number;
  lastMs: number | null;
}

export interface ObservabilityMetricsSnapshot {
  service: string;
  collectedAt: string;
  scrapingDurationMs: DurationMetricSummary;
  aiRequestLatencyMs: DurationMetricSummary;
  aiErrors: {
    requests: number;
    successes: number;
    failures: number;
    retries: number;
    http429: number;
    http5xx: number;
    timeouts: number;
    malformed: number;
    fallbacks: number;
  };
  extractionSuccessRate: {
    totalRuns: number;
    succeededRuns: number;
    blockedRuns: number;
    failedRuns: number;
    rate: number | null;
  };
  queueWaitMs: DurationMetricSummary;
  workerStats: {
    processed: number;
    failed: number;
    retries: number;
    stalled: number;
    failureRate: number | null;
  };
  supabasePersistenceErrors: {
    count: number;
    lastOperation: string | null;
    lastErrorAt: string | null;
  };
  activeBrowserSessions: number;
  mem0: {
    searchRequests: number;
    searchSuccesses: number;
    searchFailures: number;
    addRequests: number;
    addSuccesses: number;
    addFailures: number;
    updateRequests: number;
    deleteRequests: number;
    latencyMs: DurationMetricSummary;
    retries: number;
    circuitBreakerOpen: boolean;
    memoryCandidates: number;
    memoryPromotions: number;
    memoryRejections: number;
  };
  scrapingEffectiveness: {
    memoryHits: number;
    memoryMisses: number;
    memoryHitRate: number | null;
    selectorSuccessCount: number;
    selectorFailureCount: number;
    selectorSuccessRate: number | null;
    selectorFailureRate: number | null;
    memoryAssistedSuccessCount: number;
    memoryAssistedFailureCount: number;
    memoryAssistedSuccessRate: number | null;
    memoryAssistedFailureRate: number | null;
    validationAccepted: number;
    validationTotal: number;
    extractionValidationRate: number | null;
    repeatedFailures: number;
    averageExtractionDurationMs: number;
  };
}

function summarizeDurations(
  samples: number[],
  totalMs: number,
  count: number,
): DurationMetricSummary {
  if (count === 0 || samples.length === 0) {
    return { count, totalMs, avgMs: 0, p95Ms: 0, maxMs: 0, lastMs: null };
  }
  const sorted = [...samples].sort((a, b) => a - b);
  const p95Idx = Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95));
  return {
    count,
    totalMs,
    avgMs: Math.round(totalMs / count),
    p95Ms: sorted[p95Idx] ?? 0,
    maxMs: sorted[sorted.length - 1] ?? 0,
    lastMs: samples[samples.length - 1] ?? null,
  };
}

const MAX_WINDOW = 200;

export class ObservabilityMetricsRegistry {
  private scrapingSamples: number[] = [];
  private scrapingTotalMs = 0;
  private scrapingCount = 0;

  private aiSamples: number[] = [];
  private aiTotalMs = 0;
  private aiCount = 0;

  private aiErrors = {
    requests: 0,
    successes: 0,
    failures: 0,
    retries: 0,
    http429: 0,
    http5xx: 0,
    timeouts: 0,
    malformed: 0,
    fallbacks: 0,
  };

  private extractionCounts = {
    totalRuns: 0,
    succeededRuns: 0,
    blockedRuns: 0,
    failedRuns: 0,
  };

  private queueWaitSamples: number[] = [];
  private queueWaitTotalMs = 0;
  private queueWaitCount = 0;

  private workerStats = {
    processed: 0,
    failed: 0,
    retries: 0,
    stalled: 0,
  };

  private persistenceErrors = {
    count: 0,
    lastOperation: null as string | null,
    lastErrorAt: null as string | null,
  };

  private activeBrowserSessions = 0;

  private mem0Stats = {
    searchRequests: 0,
    searchSuccesses: 0,
    searchFailures: 0,
    addRequests: 0,
    addSuccesses: 0,
    addFailures: 0,
    updateRequests: 0,
    deleteRequests: 0,
    retries: 0,
    circuitBreakerOpen: false,
    memoryCandidates: 0,
    memoryPromotions: 0,
    memoryRejections: 0,
  };
  private mem0Samples: number[] = [];
  private mem0TotalMs = 0;
  private mem0Count = 0;

  private effectivenessStats = {
    memoryHits: 0,
    memoryMisses: 0,
    selectorSuccessCount: 0,
    selectorFailureCount: 0,
    memoryAssistedSuccessCount: 0,
    memoryAssistedFailureCount: 0,
    validationAccepted: 0,
    validationTotal: 0,
    repeatedFailures: 0,
  };

  constructor(private readonly service: string) {}

  private pushSample(buf: number[], value: number): void {
    buf.push(Math.max(0, Math.round(value)));
    if (buf.length > MAX_WINDOW) {
      buf.shift();
    }
  }

  recordScrapingRun(durationMs: number, outcome: 'SUCCEEDED' | 'BLOCKED' | 'FAILED'): void {
    const cleanMs = Math.max(0, Math.round(durationMs));
    this.scrapingCount++;
    this.scrapingTotalMs += cleanMs;
    this.pushSample(this.scrapingSamples, cleanMs);

    this.extractionCounts.totalRuns++;
    if (outcome === 'SUCCEEDED') this.extractionCounts.succeededRuns++;
    else if (outcome === 'BLOCKED') this.extractionCounts.blockedRuns++;
    else this.extractionCounts.failedRuns++;
  }

  recordAIRequest(durationMs: number, success = true): void {
    const cleanMs = Math.max(0, Math.round(durationMs));
    this.aiCount++;
    this.aiTotalMs += cleanMs;
    this.pushSample(this.aiSamples, cleanMs);
    this.aiErrors.requests++;
    if (success) this.aiErrors.successes++;
    else this.aiErrors.failures++;
  }

  recordAITelemetryEvent(event: {
    outcome: 'success' | 'retry' | 'failure';
    durationMs: number;
    errorType?: 'http_429' | 'http_5xx' | 'http_4xx' | 'timeout' | 'malformed' | 'network';
  }): void {
    if (event.outcome === 'retry') {
      this.aiErrors.retries++;
      if (event.errorType === 'http_429') this.aiErrors.http429++;
      if (event.errorType === 'http_5xx') this.aiErrors.http5xx++;
      if (event.errorType === 'timeout') this.aiErrors.timeouts++;
      if (event.errorType === 'malformed') this.aiErrors.malformed++;
      return;
    }
    this.recordAIRequest(event.durationMs, event.outcome === 'success');
    if (event.outcome === 'failure') {
      if (event.errorType === 'http_429') this.aiErrors.http429++;
      if (event.errorType === 'http_5xx') this.aiErrors.http5xx++;
      if (event.errorType === 'timeout') this.aiErrors.timeouts++;
      if (event.errorType === 'malformed') this.aiErrors.malformed++;
    }
  }

  recordAIFallback(): void {
    this.aiErrors.fallbacks++;
  }

  recordQueueWait(waitMs: number): void {
    const cleanMs = Math.max(0, Math.round(waitMs));
    this.queueWaitCount++;
    this.queueWaitTotalMs += cleanMs;
    this.pushSample(this.queueWaitSamples, cleanMs);
  }

  recordWorkerJobCompleted(wasRetry = false): void {
    this.workerStats.processed++;
    if (wasRetry) this.workerStats.retries++;
  }

  recordWorkerJobFailed(wasRetry = false): void {
    this.workerStats.processed++;
    this.workerStats.failed++;
    if (wasRetry) this.workerStats.retries++;
  }

  recordWorkerStalled(): void {
    this.workerStats.stalled++;
  }

  recordSupabasePersistenceError(operation: string): void {
    this.persistenceErrors.count++;
    this.persistenceErrors.lastOperation = operation;
    this.persistenceErrors.lastErrorAt = new Date().toISOString();
  }

  setActiveBrowserSessions(count: number): void {
    this.activeBrowserSessions = Math.max(0, count);
  }

  recordMem0Operation(params: {
    operation: 'search' | 'add' | 'update' | 'delete';
    durationMs: number;
    success: boolean;
    retries?: number;
  }): void {
    const cleanMs = Math.max(0, Math.round(params.durationMs));
    this.mem0Count++;
    this.mem0TotalMs += cleanMs;
    this.pushSample(this.mem0Samples, cleanMs);
    if (params.retries) this.mem0Stats.retries += params.retries;

    if (params.operation === 'search') {
      this.mem0Stats.searchRequests++;
      if (params.success) this.mem0Stats.searchSuccesses++;
      else this.mem0Stats.searchFailures++;
    } else if (params.operation === 'add') {
      this.mem0Stats.addRequests++;
      if (params.success) this.mem0Stats.addSuccesses++;
      else this.mem0Stats.addFailures++;
    } else if (params.operation === 'update') {
      this.mem0Stats.updateRequests++;
    } else {
      this.mem0Stats.deleteRequests++;
    }
  }

  setMem0CircuitOpen(open: boolean): void {
    this.mem0Stats.circuitBreakerOpen = open;
  }

  recordMem0Candidate(): void {
    this.mem0Stats.memoryCandidates++;
  }

  recordMem0Promotion(): void {
    this.mem0Stats.memoryPromotions++;
  }

  recordMem0Rejection(): void {
    this.mem0Stats.memoryRejections++;
  }

  recordScrapingEffectiveness(params: {
    memoryHit?: boolean;
    usedMemoryAssist?: boolean;
    selectorSucceeded?: boolean;
    acceptedCount?: number;
    rejectedCount?: number;
    repeatedFailure?: boolean;
  }): void {
    if (params.memoryHit === true) this.effectivenessStats.memoryHits++;
    else if (params.memoryHit === false) this.effectivenessStats.memoryMisses++;

    if (params.selectorSucceeded === true) this.effectivenessStats.selectorSuccessCount++;
    else if (params.selectorSucceeded === false) this.effectivenessStats.selectorFailureCount++;

    if (params.usedMemoryAssist) {
      if (params.selectorSucceeded) this.effectivenessStats.memoryAssistedSuccessCount++;
      else this.effectivenessStats.memoryAssistedFailureCount++;
    }

    const acc = Math.max(0, params.acceptedCount ?? 0);
    const rej = Math.max(0, params.rejectedCount ?? 0);
    this.effectivenessStats.validationAccepted += acc;
    this.effectivenessStats.validationTotal += acc + rej;
    if (params.repeatedFailure) this.effectivenessStats.repeatedFailures++;
  }

  snapshot(): ObservabilityMetricsSnapshot {
    const totalWorker = this.workerStats.processed;
    const totalExt = this.extractionCounts.totalRuns;
    const totalMemSearches =
      this.effectivenessStats.memoryHits + this.effectivenessStats.memoryMisses;
    const totalSelectors =
      this.effectivenessStats.selectorSuccessCount + this.effectivenessStats.selectorFailureCount;
    const totalAssisted =
      this.effectivenessStats.memoryAssistedSuccessCount +
      this.effectivenessStats.memoryAssistedFailureCount;
    const scrapingSummary = summarizeDurations(
      this.scrapingSamples,
      this.scrapingTotalMs,
      this.scrapingCount,
    );
    return {
      service: this.service,
      collectedAt: new Date().toISOString(),
      scrapingDurationMs: scrapingSummary,
      aiRequestLatencyMs: summarizeDurations(this.aiSamples, this.aiTotalMs, this.aiCount),
      aiErrors: { ...this.aiErrors },
      extractionSuccessRate: {
        ...this.extractionCounts,
        rate:
          totalExt > 0
            ? Math.round((this.extractionCounts.succeededRuns / totalExt) * 10_000) / 10_000
            : null,
      },
      queueWaitMs: summarizeDurations(
        this.queueWaitSamples,
        this.queueWaitTotalMs,
        this.queueWaitCount,
      ),
      workerStats: {
        ...this.workerStats,
        failureRate:
          totalWorker > 0
            ? Math.round((this.workerStats.failed / totalWorker) * 10_000) / 10_000
            : null,
      },
      supabasePersistenceErrors: { ...this.persistenceErrors },
      activeBrowserSessions: this.activeBrowserSessions,
      mem0: {
        ...this.mem0Stats,
        latencyMs: summarizeDurations(this.mem0Samples, this.mem0TotalMs, this.mem0Count),
      },
      scrapingEffectiveness: {
        ...this.effectivenessStats,
        memoryHitRate:
          totalMemSearches > 0
            ? Math.round((this.effectivenessStats.memoryHits / totalMemSearches) * 10_000) / 10_000
            : null,
        selectorSuccessRate:
          totalSelectors > 0
            ? Math.round((this.effectivenessStats.selectorSuccessCount / totalSelectors) * 10_000) /
              10_000
            : null,
        selectorFailureRate:
          totalSelectors > 0
            ? Math.round((this.effectivenessStats.selectorFailureCount / totalSelectors) * 10_000) /
              10_000
            : null,
        memoryAssistedSuccessRate:
          totalAssisted > 0
            ? Math.round(
                (this.effectivenessStats.memoryAssistedSuccessCount / totalAssisted) * 10_000,
              ) / 10_000
            : null,
        memoryAssistedFailureRate:
          totalAssisted > 0
            ? Math.round(
                (this.effectivenessStats.memoryAssistedFailureCount / totalAssisted) * 10_000,
              ) / 10_000
            : null,
        extractionValidationRate:
          this.effectivenessStats.validationTotal > 0
            ? Math.round(
                (this.effectivenessStats.validationAccepted /
                  this.effectivenessStats.validationTotal) *
                  10_000,
              ) / 10_000
            : null,
        averageExtractionDurationMs: scrapingSummary.avgMs,
      },
    };
  }
}

const registries = new Map<string, ObservabilityMetricsRegistry>();

export function getMetricsRegistry(service: string): ObservabilityMetricsRegistry {
  let reg = registries.get(service);
  if (!reg) {
    reg = new ObservabilityMetricsRegistry(service);
    registries.set(service, reg);
  }
  return reg;
}
