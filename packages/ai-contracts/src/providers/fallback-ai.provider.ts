import type {
  AgentTurnRequest,
  AgentTurnResponse,
  AIProvider,
  AIProviderHealth,
  AIProviderTelemetrySnapshot,
  StructuredAIRequest,
  StructuredAIResult,
} from '../index.js';

export interface FallbackAIProviderOptions {
  primary: AIProvider;
  fallback?: AIProvider | null;
  onFallback?: (info: {
    primaryProviderId: string;
    fallbackProviderId: string;
    taskType: string;
    errorMessage: string;
  }) => void;
}

/**
 * Wraps a primary live AIProvider with a strictly non-mock secondary live provider.
 * Refuses MockAIProvider as a fallback to prevent silent mock substitution in production.
 */
export class FallbackAIProvider implements AIProvider {
  readonly providerId: string;
  private fallbackCount = 0;

  constructor(private readonly options: FallbackAIProviderOptions) {
    if (options.fallback && options.fallback.providerId === 'mock') {
      throw new Error('FallbackAIProvider refuses MockAIProvider as a fallback target.');
    }
    this.providerId = options.fallback
      ? `${options.primary.providerId}->${options.fallback.providerId}`
      : options.primary.providerId;
  }

  async generateStructured<T>(request: StructuredAIRequest<T>): Promise<StructuredAIResult<T>> {
    try {
      return await this.options.primary.generateStructured(request);
    } catch (primaryErr) {
      if (!this.options.fallback) {
        throw primaryErr;
      }
      this.fallbackCount++;
      this.options.onFallback?.({
        primaryProviderId: this.options.primary.providerId,
        fallbackProviderId: this.options.fallback.providerId,
        taskType: request.taskType,
        errorMessage: primaryErr instanceof Error ? primaryErr.message : String(primaryErr),
      });
      return this.options.fallback.generateStructured(request);
    }
  }

  async generateAgentTurn(request: AgentTurnRequest): Promise<AgentTurnResponse> {
    if (!this.options.primary.generateAgentTurn) {
      throw new Error(
        `Primary AI provider "${this.options.primary.providerId}" does not support agent turns.`,
      );
    }
    try {
      return await this.options.primary.generateAgentTurn(request);
    } catch (primaryErr) {
      if (request.signal?.aborted || !this.options.fallback?.generateAgentTurn) {
        throw primaryErr;
      }
      this.fallbackCount++;
      this.options.onFallback?.({
        primaryProviderId: this.options.primary.providerId,
        fallbackProviderId: this.options.fallback.providerId,
        taskType: 'ASSISTANT_AGENT_TURN',
        errorMessage: primaryErr instanceof Error ? primaryErr.message : String(primaryErr),
      });
      return this.options.fallback.generateAgentTurn(request);
    }
  }

  async healthCheck(): Promise<AIProviderHealth> {
    const primaryHealth = await this.options.primary.healthCheck();
    if (!this.options.fallback) {
      return primaryHealth;
    }
    const fallbackHealth = await this.options.fallback.healthCheck();
    return {
      providerId: this.providerId,
      healthy: primaryHealth.healthy || fallbackHealth.healthy,
      mode: 'live',
      message: `primary=${primaryHealth.healthy ? 'ok' : primaryHealth.message}; fallback=${fallbackHealth.healthy ? 'ok' : fallbackHealth.message}`,
      checkedAt: new Date().toISOString(),
    };
  }

  getTelemetrySnapshot(): AIProviderTelemetrySnapshot {
    const pSnap = this.options.primary.getTelemetrySnapshot?.() ?? {
      providerId: this.options.primary.providerId,
      requests: 0,
      successes: 0,
      failures: 0,
      retries: 0,
      http429: 0,
      http5xx: 0,
      timeouts: 0,
      malformed: 0,
      totalLatencyMs: 0,
      latenciesMs: [],
    };
    const fSnap = this.options.fallback?.getTelemetrySnapshot?.();
    return {
      providerId: this.providerId,
      requests: pSnap.requests + (fSnap?.requests ?? 0),
      successes: pSnap.successes + (fSnap?.successes ?? 0),
      failures: pSnap.failures + (fSnap?.failures ?? 0),
      retries: pSnap.retries + (fSnap?.retries ?? 0),
      http429: pSnap.http429 + (fSnap?.http429 ?? 0),
      http5xx: pSnap.http5xx + (fSnap?.http5xx ?? 0),
      timeouts: pSnap.timeouts + (fSnap?.timeouts ?? 0),
      malformed: pSnap.malformed + (fSnap?.malformed ?? 0),
      fallbackCount: this.fallbackCount,
      totalLatencyMs: pSnap.totalLatencyMs + (fSnap?.totalLatencyMs ?? 0),
      latenciesMs: [...pSnap.latenciesMs, ...(fSnap?.latenciesMs ?? [])],
    };
  }
}
