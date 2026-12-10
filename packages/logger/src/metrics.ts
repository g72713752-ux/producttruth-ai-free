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

  snapshot(): ObservabilityMetricsSnapshot {
    const totalWorker = this.workerStats.processed;
    const totalExt = this.extractionCounts.totalRuns;
    return {
      service: this.service,
      collectedAt: new Date().toISOString(),
      scrapingDurationMs: summarizeDurations(
        this.scrapingSamples,
        this.scrapingTotalMs,
        this.scrapingCount,
      ),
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
