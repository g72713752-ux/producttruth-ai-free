import type {
  AIProvider,
  AIProviderHealth,
  StructuredAIRequest,
  StructuredAIResult,
} from '../index.js';

export class AIOutputValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AIOutputValidationError';
  }
}

export interface OpenAICompatibleOptions {
  providerId?: string;
  apiKey: string;
  baseUrl?: string;
  model?: string;
  timeoutMs?: number;
  reasoningEffort?: 'low' | 'medium' | 'high';
  fetchImpl?: typeof fetch;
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
  private readonly fetchImpl: typeof fetch;

  constructor(private readonly options: OpenAICompatibleOptions) {
    this.providerId = options.providerId ?? 'openai';
    this.baseUrl = (options.baseUrl ?? 'https://api.tokenrouter.com/v1').replace(/\/$/, '');
    this.model = options.model ?? 'deepseek/deepseek-v4.1-flash-1017-free';
    this.timeoutMs = options.timeoutMs ?? 45000;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  async generateStructured<T>(request: StructuredAIRequest<T>): Promise<StructuredAIResult<T>> {
    if (!this.options.apiKey) {
      throw new Error('OPENAI_API_KEY is not configured.');
    }

    const start = Date.now();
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

    let response: Response | null = null;
    let lastError: unknown;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        response = await this.fetchImpl(`${this.baseUrl}/chat/completions`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${this.options.apiKey}`,
          },
          body: JSON.stringify(requestBody),
          signal: AbortSignal.timeout(this.timeoutMs),
        });
        if (response.ok || (response.status !== 429 && response.status < 500) || attempt === 1) {
          break;
        }
      } catch (err) {
        lastError = err;
        const msg = err instanceof Error ? `${err.name} ${err.message}` : String(err);
        const transient = /timeout|abort|econnreset|fetch failed|network/i.test(msg);
        if (!transient || attempt === 1) {
          throw err;
        }
      }
      await new Promise((r) => setTimeout(r, 1500));
    }

    if (!response) {
      throw lastError instanceof Error ? lastError : new Error('AI request failed.');
    }

    if (!response.ok) {
      const errBody = await response.text().catch(() => '');
      throw new Error(
        `AI provider (${this.providerId}) HTTP ${response.status}: ${errBody.slice(0, 300)}`,
      );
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

    return {
      providerId: this.providerId,
      model: this.model,
      promptVersion: request.promptVersion,
      taskType: request.taskType,
      data: validated.data,
      durationMs: Math.max(1, Date.now() - start),
      tokenUsage: { inputTokens, outputTokens, totalTokens },
      estimatedCostUsd: this.model.includes('free')
        ? 0
        : Math.round(((inputTokens * 0.00015 + outputTokens * 0.0006) / 1000) * 1e6) / 1e6,
      validationStatus: 'VALID',
    };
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
