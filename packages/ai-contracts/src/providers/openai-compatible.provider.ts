import type {
  AIProvider,
  AIProviderHealth,
  AIProviderTelemetrySnapshot,
  StructuredAIRequest,
  StructuredAIResult,
} from '../index.js';

export class AIOutputValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AIOutputValidationError';
  }
}

class HttpProviderStatusError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'HttpProviderStatusError';
  }
}

export interface OpenAICompatibleTelemetryEvent {
  providerId: string;
  model: string;
  taskType: string;
  attempt: number;
  durationMs: number;
  outcome: 'success' | 'retry' | 'failure';
  statusCode?: number;
  errorType?: 'http_429' | 'http_5xx' | 'http_4xx' | 'timeout' | 'malformed' | 'network';
}

export interface OpenAICompatibleOptions {
  providerId?: string;
  apiKey: string;
  baseUrl?: string;
  model?: string;
  timeoutMs?: number;
  maxRetries?: number;
  retryBaseDelayMs?: number;
  reasoningEffort?: 'low' | 'medium' | 'high';
  fetchImpl?: typeof fetch;
  onTelemetry?: (event: OpenAICompatibleTelemetryEvent) => void;
}

interface OpenAIChatCompletionResponse {
  choices?: Array<{
    message?: {
      content?: string | null;
    };
  }>;
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    total_tokens?: number;
  };
}

function extractJsonText(raw: string): string {
  let cleaned = raw.trim();
  // Strip <think>...</think> blocks if a reasoning model emits them in content
  cleaned = cleaned.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
  // Strip markdown code fences if present
  const fenceMatch = cleaned.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
  if (fenceMatch?.[1]) {
    cleaned = fenceMatch[1].trim();
  }
  if (!cleaned.startsWith('{') && !cleaned.startsWith('[')) {
    const firstBrace = cleaned.indexOf('{');
    const lastBrace = cleaned.lastIndexOf('}');
    if (firstBrace >= 0 && lastBrace > firstBrace) {
      cleaned = cleaned.slice(firstBrace, lastBrace + 1);
    }
  }
  return cleaned;
}

export class OpenAICompatibleAIProvider implements AIProvider {
  readonly providerId: string;
  private readonly baseUrl: string;
  private readonly model: string;
  private readonly timeoutMs: number;
  private readonly maxRetries: number;
  private readonly retryBaseDelayMs: number;
  private readonly fetchImpl: typeof fetch;
  private readonly telemetry: AIProviderTelemetrySnapshot;

  constructor(private readonly options: OpenAICompatibleOptions) {
    this.providerId = options.providerId ?? 'openai';
    this.baseUrl = (options.baseUrl ?? 'https://api.tokenrouter.com/v1').replace(/\/$/, '');
    this.model = options.model ?? 'deepseek/deepseek-v4.1-flash-1017-free';
    this.timeoutMs = options.timeoutMs ?? 45000;
    this.maxRetries = Math.max(0, options.maxRetries ?? 2);
    this.retryBaseDelayMs = Math.max(25, options.retryBaseDelayMs ?? 1000);
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.telemetry = {
      providerId: this.providerId,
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
  }

  getTelemetrySnapshot(): AIProviderTelemetrySnapshot {
    return {
      ...this.telemetry,
      latenciesMs: [...this.telemetry.latenciesMs],
    };
  }

  private computeRetryDelayMs(attempt: number): number {
    const jitter = Math.floor(Math.random() * Math.min(250, this.retryBaseDelayMs));
    return Math.min(15_000, this.retryBaseDelayMs * 2 ** attempt + jitter);
  }

  async generateStructured<T>(request: StructuredAIRequest<T>): Promise<StructuredAIResult<T>> {
    if (!this.options.apiKey) {
      throw new Error('OPENAI_API_KEY is not configured.');
    }

    const start = Date.now();
    this.telemetry.requests++;

    const requestBody: Record<string, unknown> = {
      model: this.model,
      temperature: request.temperature ?? 0,
      max_tokens: request.maxTokens ?? 4096,
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: request.systemInstruction },
        { role: 'user', content: request.userPayload },
      ],
    };

    const effort =
      this.options.reasoningEffort ??
      (this.baseUrl.includes('tokenrouter') || this.model.includes('deepseek') ? 'low' : undefined);
    if (effort) {
      requestBody.reasoning_effort = effort;
    }

    let lastError: unknown;
    let malformedRetries = 0;

    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      const attemptStart = Date.now();
      try {
        const response = await this.fetchImpl(`${this.baseUrl}/chat/completions`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${this.options.apiKey}`,
          },
          body: JSON.stringify(requestBody),
          signal: AbortSignal.timeout(this.timeoutMs),
        });

        if (!response.ok) {
          const errBody = await response.text().catch(() => '');
          const is429 = response.status === 429;
          const is5xx = response.status >= 500;
          if (is429) this.telemetry.http429++;
          if (is5xx) this.telemetry.http5xx++;

          const err = new HttpProviderStatusError(
            `AI provider (${this.providerId}) HTTP ${response.status}: ${errBody.slice(0, 300)}`,
          );
          lastError = err;

          if ((is429 || is5xx) && attempt < this.maxRetries) {
            this.telemetry.retries++;
            this.options.onTelemetry?.({
              providerId: this.providerId,
              model: this.model,
              taskType: request.taskType,
              attempt: attempt + 1,
              durationMs: Date.now() - attemptStart,
              outcome: 'retry',
              statusCode: response.status,
              errorType: is429 ? 'http_429' : 'http_5xx',
            });
            await new Promise((r) => setTimeout(r, this.computeRetryDelayMs(attempt)));
            continue;
          }

          this.telemetry.failures++;
          this.options.onTelemetry?.({
            providerId: this.providerId,
            model: this.model,
            taskType: request.taskType,
            attempt: attempt + 1,
            durationMs: Date.now() - attemptStart,
            outcome: 'failure',
            statusCode: response.status,
            errorType: is429 ? 'http_429' : is5xx ? 'http_5xx' : 'http_4xx',
          });
          throw err;
        }

        const json = (await response.json()) as OpenAIChatCompletionResponse;
        const rawContent = json.choices?.[0]?.message?.content;
        if (!rawContent) {
          throw new AIOutputValidationError('AI provider returned empty message content.');
        }

        let parsedJson: unknown;
        try {
          parsedJson = JSON.parse(extractJsonText(rawContent));
        } catch {
          throw new AIOutputValidationError('AI provider returned non-JSON content.');
        }

        const validated = request.schema.safeParse(parsedJson);
        if (!validated.success) {
          const details = validated.error.issues
            .map((i) => `${i.path.join('.')}: ${i.message}`)
            .join('; ');
          throw new AIOutputValidationError(
            `AI structured output failed schema validation: ${details}`,
          );
        }

        const inputTokens = json.usage?.prompt_tokens ?? 0;
        const outputTokens = json.usage?.completion_tokens ?? 0;
        const totalTokens = json.usage?.total_tokens ?? inputTokens + outputTokens;
        const totalLatency = Math.max(1, Date.now() - start);
        this.telemetry.successes++;
        this.telemetry.totalLatencyMs += totalLatency;
        this.telemetry.latenciesMs.push(totalLatency);
        this.options.onTelemetry?.({
          providerId: this.providerId,
          model: this.model,
          taskType: request.taskType,
          attempt: attempt + 1,
          durationMs: totalLatency,
          outcome: 'success',
        });

        return {
          providerId: this.providerId,
          model: this.model,
          promptVersion: request.promptVersion,
          taskType: request.taskType,
          data: validated.data,
          durationMs: totalLatency,
          tokenUsage: { inputTokens, outputTokens, totalTokens },
          estimatedCostUsd: this.model.includes('free')
            ? 0
            : Math.round(((inputTokens * 0.00015 + outputTokens * 0.0006) / 1000) * 1e6) / 1e6,
          validationStatus: 'VALID',
        };
      } catch (err) {
        lastError = err;
        if (err instanceof AIOutputValidationError) {
          this.telemetry.malformed++;
          if (malformedRetries < 1 && attempt < this.maxRetries) {
            malformedRetries++;
            this.telemetry.retries++;
            this.options.onTelemetry?.({
              providerId: this.providerId,
              model: this.model,
              taskType: request.taskType,
              attempt: attempt + 1,
              durationMs: Date.now() - attemptStart,
              outcome: 'retry',
              errorType: 'malformed',
            });
            await new Promise((r) => setTimeout(r, this.computeRetryDelayMs(attempt)));
            continue;
          }
          this.telemetry.failures++;
          this.options.onTelemetry?.({
            providerId: this.providerId,
            model: this.model,
            taskType: request.taskType,
            attempt: attempt + 1,
            durationMs: Date.now() - attemptStart,
            outcome: 'failure',
            errorType: 'malformed',
          });
          throw err;
        }

        const msg = err instanceof Error ? `${err.name} ${err.message}` : String(err);
        const isTimeout = /timeout|abort/i.test(msg);
        if (isTimeout) this.telemetry.timeouts++;
        const transient = /timeout|abort|econnreset|fetch failed|network/i.test(msg);

        if (transient && attempt < this.maxRetries) {
          this.telemetry.retries++;
          this.options.onTelemetry?.({
            providerId: this.providerId,
            model: this.model,
            taskType: request.taskType,
            attempt: attempt + 1,
            durationMs: Date.now() - attemptStart,
            outcome: 'retry',
            errorType: isTimeout ? 'timeout' : 'network',
          });
          await new Promise((r) => setTimeout(r, this.computeRetryDelayMs(attempt)));
          continue;
        }

        if (!(err instanceof HttpProviderStatusError)) {
          this.telemetry.failures++;
          this.options.onTelemetry?.({
            providerId: this.providerId,
            model: this.model,
            taskType: request.taskType,
            attempt: attempt + 1,
            durationMs: Date.now() - attemptStart,
            outcome: 'failure',
            errorType: isTimeout ? 'timeout' : 'network',
          });
        }
        throw err;
      }
    }

    this.telemetry.failures++;
    throw lastError instanceof Error ? lastError : new Error('AI request failed after retries.');
  }

  async healthCheck(): Promise<AIProviderHealth> {
    if (!this.options.apiKey) {
      return {
        providerId: this.providerId,
        healthy: false,
        mode: 'live',
        message: 'OPENAI_API_KEY missing',
        checkedAt: new Date().toISOString(),
      };
    }

    try {
      const res = await this.fetchImpl(`${this.baseUrl}/models`, {
        method: 'GET',
        headers: { Authorization: `Bearer ${this.options.apiKey}` },
        signal: AbortSignal.timeout(this.timeoutMs),
      });
      return {
        providerId: this.providerId,
        healthy: res.ok,
        mode: 'live',
        message: res.ok
          ? `${this.providerId} (${this.baseUrl}) reachable with model ${this.model}`
          : `${this.providerId} health check HTTP ${res.status}`,
        checkedAt: new Date().toISOString(),
      };
    } catch (error) {
      return {
        providerId: this.providerId,
        healthy: false,
        mode: 'live',
        message: error instanceof Error ? error.message : 'AI provider connection error',
        checkedAt: new Date().toISOString(),
      };
    }
  }
}
