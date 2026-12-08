export interface StagehandRunMetrics {
  browserStartupMs: number;
  navigationMs: number;
  observeMs: number;
  actMs: number;
  extractMs: number;
  pagesProcessed: number;
  reviewsExtracted: number;
  reviewsValidated: number;
  selectorFallbacksUsed: number;
  extractionFailures: number;
  browserCrashes: number;
  jobRecoveries: number;
  modelTokensTotal: number;
}

export class StagehandMetricsCollector {
  private readonly totals: StagehandRunMetrics = {
    browserStartupMs: 0,
    navigationMs: 0,
    observeMs: 0,
    actMs: 0,
    extractMs: 0,
    pagesProcessed: 0,
    reviewsExtracted: 0,
    reviewsValidated: 0,
    selectorFallbacksUsed: 0,
    extractionFailures: 0,
    browserCrashes: 0,
    jobRecoveries: 0,
    modelTokensTotal: 0,
  };

  record(delta: Partial<StagehandRunMetrics>): void {
    for (const [k, v] of Object.entries(delta)) {
      if (typeof v === 'number') {
        const key = k as keyof StagehandRunMetrics;
        this.totals[key] += v;
      }
    }
  }

  snapshot(): StagehandRunMetrics {
    return { ...this.totals };
  }
}
