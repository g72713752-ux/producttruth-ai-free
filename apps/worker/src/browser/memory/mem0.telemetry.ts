import {
  getMetricsRegistry,
  type ObservabilityMetricsRegistry,
  type StructuredLogger,
} from '@producttruth/logger';

export interface Mem0CircuitState {
  open: boolean;
  consecutiveFailures: number;
  openedAtMs: number | null;
  lastError: string | null;
  lastSuccessSearchAt: string | null;
  lastSuccessWriteAt: string | null;
  recentErrors: Array<{ operation: string; message: string; at: string }>;
}

export class Mem0TelemetryController {
  private consecutiveFailures = 0;
  private openedAtMs: number | null = null;
  private lastError: string | null = null;
  private lastSuccessSearchAt: string | null = null;
  private lastSuccessWriteAt: string | null = null;
  private readonly recentErrors: Array<{ operation: string; message: string; at: string }> = [];

  constructor(
    private readonly options: {
      threshold: number;
      cooldownMs: number;
      maxRetries: number;
      metrics?: ObservabilityMetricsRegistry;
      logger?: StructuredLogger;
    },
  ) {}

  private get metrics(): ObservabilityMetricsRegistry {
    return this.options.metrics ?? getMetricsRegistry('worker');
  }

  isCircuitOpen(): boolean {
    if (this.openedAtMs === null) return false;
    if (Date.now() - this.openedAtMs >= this.options.cooldownMs) {
      // Half-open recovery attempt allowed
      this.openedAtMs = null;
      this.consecutiveFailures = 0;
      this.metrics.setMem0CircuitOpen(false);
      return false;
    }
    return true;
  }

  getCircuitState(): Mem0CircuitState {
    return {
      open: this.isCircuitOpen(),
      consecutiveFailures: this.consecutiveFailures,
      openedAtMs: this.openedAtMs,
      lastError: this.lastError,
      lastSuccessSearchAt: this.lastSuccessSearchAt,
      lastSuccessWriteAt: this.lastSuccessWriteAt,
      recentErrors: [...this.recentErrors],
    };
  }

  recordSuccess(
    operation: 'search' | 'add' | 'update' | 'delete',
    durationMs: number,
    retries = 0,
  ): void {
    this.consecutiveFailures = 0;
    if (this.openedAtMs !== null) {
      this.openedAtMs = null;
      this.metrics.setMem0CircuitOpen(false);
    }
    const now = new Date().toISOString();
    if (operation === 'search') this.lastSuccessSearchAt = now;
    if (operation === 'add' || operation === 'update') this.lastSuccessWriteAt = now;
    this.metrics.recordMem0Operation({ operation, durationMs, success: true, retries });
  }

  recordFailure(
    operation: 'search' | 'add' | 'update' | 'delete',
    durationMs: number,
    error: unknown,
    retries = 0,
  ): void {
    const message = error instanceof Error ? error.message : String(error);
    this.consecutiveFailures++;
    this.lastError = message;
    this.recentErrors.unshift({
      operation,
      message: message.slice(0, 240),
      at: new Date().toISOString(),
    });
    if (this.recentErrors.length > 20) this.recentErrors.pop();

    this.metrics.recordMem0Operation({ operation, durationMs, success: false, retries });
    if (this.consecutiveFailures >= this.options.threshold) {
      this.openedAtMs = Date.now();
      this.metrics.setMem0CircuitOpen(true);
      this.options.logger?.warn('Mem0 circuit breaker opened after consecutive failures', {
        operation,
        consecutiveFailures: this.consecutiveFailures,
        cooldownMs: this.options.cooldownMs,
      });
    }
  }

  async executeWithResilience<T>(params: {
    operation: 'search' | 'add' | 'update' | 'delete';
    timeoutMs: number;
    run: () => Promise<T>;
  }): Promise<T> {
    if (this.isCircuitOpen()) {
      throw new Error('Mem0 circuit breaker is OPEN; skipping call to protect scraping path.');
    }

    const start = Date.now();
    let retries = 0;
    let lastErr: unknown;

    for (let attempt = 0; attempt <= this.options.maxRetries; attempt++) {
      try {
        const result = await Promise.race([
          params.run(),
          new Promise<never>((_, reject) =>
            setTimeout(
              () =>
                reject(new Error(`Mem0 ${params.operation} timed out after ${params.timeoutMs}ms`)),
              params.timeoutMs,
            ),
          ),
        ]);
        this.recordSuccess(params.operation, Date.now() - start, retries);
        return result;
      } catch (err) {
        lastErr = err;
        const msg = err instanceof Error ? err.message : String(err);
        const isConfigError = /requires MEM0_|forbidden in production|Invalid /i.test(msg);
        if (isConfigError || attempt >= this.options.maxRetries) {
          this.recordFailure(params.operation, Date.now() - start, err, retries);
          throw err;
        }
        retries++;
        const backoff = Math.min(4000, 200 * 2 ** attempt + Math.floor(Math.random() * 100));
        await new Promise((r) => setTimeout(r, backoff));
      }
    }

    this.recordFailure(params.operation, Date.now() - start, lastErr, retries);
    throw lastErr instanceof Error ? lastErr : new Error('Mem0 operation failed.');
  }
}
