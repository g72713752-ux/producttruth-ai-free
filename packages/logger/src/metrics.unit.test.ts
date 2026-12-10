import { describe, expect, it } from 'vitest';
import { ObservabilityMetricsRegistry } from './metrics.js';

describe('ObservabilityMetricsRegistry', () => {
  it('tracks scraping, AI latency/errors, queue wait, worker stats, DB errors, and browser sessions', () => {
    const registry = new ObservabilityMetricsRegistry('worker-test');

    registry.recordScrapingRun(1200, 'SUCCEEDED');
    registry.recordScrapingRun(800, 'BLOCKED');
    registry.recordAITelemetryEvent({ outcome: 'retry', durationMs: 500, errorType: 'http_429' });
    registry.recordAITelemetryEvent({ outcome: 'success', durationMs: 2200 });
    registry.recordAIFallback();
    registry.recordQueueWait(45);
    registry.recordWorkerJobCompleted(false);
    registry.recordWorkerJobFailed(true);
    registry.recordWorkerStalled();
    registry.recordSupabasePersistenceError('upsert_reviews');
    registry.setActiveBrowserSessions(2);

    const snap = registry.snapshot();
    expect(snap.service).toBe('worker-test');
    expect(snap.scrapingDurationMs.count).toBe(2);
    expect(snap.scrapingDurationMs.avgMs).toBe(1000);
    expect(snap.extractionSuccessRate.rate).toBe(0.5);
    expect(snap.aiRequestLatencyMs.count).toBe(1);
    expect(snap.aiErrors.http429).toBe(1);
    expect(snap.aiErrors.retries).toBe(1);
    expect(snap.aiErrors.fallbacks).toBe(1);
    expect(snap.queueWaitMs.lastMs).toBe(45);
    expect(snap.workerStats.processed).toBe(2);
    expect(snap.workerStats.failed).toBe(1);
    expect(snap.workerStats.failureRate).toBe(0.5);
    expect(snap.workerStats.stalled).toBe(1);
    expect(snap.supabasePersistenceErrors.count).toBe(1);
    expect(snap.activeBrowserSessions).toBe(2);
  });
});
