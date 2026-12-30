import type {
  AgentChatMessage,
  AgentToolCall,
  AgentTurnRequest,
  AgentTurnResponse,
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
  maxRetries?: number;
  retryBaseDelayMs?: number;
  fetchImpl?: typeof fetch;
}

interface OpenAIResponseToolCall {
  id?: string;
  type?: string;
  function?: {
    name?: string;
    arguments?: string;
  };
}

interface OpenAIChatCompletionResponse {
  choices?: Array<{
    message?: {
      content?: string | null;
      tool_calls?: OpenAIResponseToolCall[];
    };
  }>;
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    total_tokens?: number;
  };
}

function toOpenAIMessages(messages: AgentChatMessage[]): Array<Record<string, unknown>> {
  return messages.map((message) => {
    if (message.role === 'assistant' && message.tool_calls?.length) {
      return {
        role: 'assistant',
        content: message.content ?? null,
        tool_calls: message.tool_calls.map((call) => ({
          id: call.id,
          type: 'function',
          function: { name: call.function.name, arguments: call.function.arguments },
        })),
      };
    }
    if (message.role === 'tool') {
      return {
        role: 'tool',
        tool_call_id: message.tool_call_id,
        content: message.content ?? '',
      };
    }
    return { role: message.role, content: message.content ?? '' };
  });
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

  constructor(private readonly options: OpenAICompatibleOptions) {
    this.providerId = options.providerId ?? 'openai';
    this.baseUrl = (options.baseUrl ?? 'https://api.tokenrouter.com/v1').replace(/\/$/, '');
    this.model = options.model ?? 'deepseek/deepseek-v4.1-flash-1017-free';
    this.timeoutMs = options.timeoutMs ?? 45000;
    this.maxRetries = Math.max(0, Math.min(options.maxRetries ?? 3, 8));
    this.retryBaseDelayMs = Math.max(50, options.retryBaseDelayMs ?? 1500);
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  private retryDelayMs(attempt: number, response: Response | null): number {
    const retryAfter = Number(response?.headers?.get?.('retry-after'));
    if (Number.isFinite(retryAfter) && retryAfter > 0) {
      return Math.min(retryAfter * 1000, 60_000);
    }
    return Math.min(this.retryBaseDelayMs * 2 ** attempt, 45_000);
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

    const maxValidationAttempts = 3;
    let lastValidationError: AIOutputValidationError | null = null;

    for (
      let validationAttempt = 0;
      validationAttempt < maxValidationAttempts;
      validationAttempt++
    ) {
      let response: Response | null = null;
      let lastError: unknown;
      const maxAttempts = this.maxRetries + 1;
      for (let attempt = 0; attempt < maxAttempts; attempt++) {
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
          if (response.ok) break;
          if (response.status !== 429 && response.status < 500) break;
          if (attempt === maxAttempts - 1) break;
        } catch (err) {
          lastError = err;
          const msg = err instanceof Error ? `${err.name} ${err.message}` : String(err);
          const transient = /timeout|abort|econnreset|fetch failed|network/i.test(msg);
          if (!transient || attempt === maxAttempts - 1) {
            throw err;
          }
        }
        const waitMs = this.retryDelayMs(attempt, response);
        await new Promise((resolve) => setTimeout(resolve, waitMs));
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

      let json: OpenAIChatCompletionResponse;
      try {
        json = (await response.json()) as OpenAIChatCompletionResponse;
      } catch {
        lastValidationError = new AIOutputValidationError(
          'AI provider returned invalid response JSON.',
        );
        if (validationAttempt < maxValidationAttempts - 1) {
          await new Promise((resolve) => setTimeout(resolve, 500 * (validationAttempt + 1)));
          continue;
        }
        throw lastValidationError;
      }

      const rawContent = json.choices?.[0]?.message?.content;
      if (!rawContent) {
        lastValidationError = new AIOutputValidationError(
          'AI provider returned empty message content.',
        );
        if (validationAttempt < maxValidationAttempts - 1) {
          await new Promise((resolve) => setTimeout(resolve, 500 * (validationAttempt + 1)));
          continue;
        }
        throw lastValidationError;
      }

      let parsedJson: unknown;
      try {
        parsedJson = JSON.parse(extractJsonText(rawContent));
      } catch {
        lastValidationError = new AIOutputValidationError('AI provider returned non-JSON content.');
        if (validationAttempt < maxValidationAttempts - 1) {
          await new Promise((resolve) => setTimeout(resolve, 500 * (validationAttempt + 1)));
          continue;
        }
        throw lastValidationError;
      }

      const validated = request.schema.safeParse(parsedJson);
      if (!validated.success) {
        const details = validated.error.issues
          .map((i) => `${i.path.join('.')}: ${i.message}`)
          .join('; ');
        lastValidationError = new AIOutputValidationError(
          `AI structured output failed schema validation: ${details}`,
        );
        if (validationAttempt < maxValidationAttempts - 1) {
          await new Promise((resolve) => setTimeout(resolve, 500 * (validationAttempt + 1)));
          continue;
        }
        throw lastValidationError;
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

    throw (
      lastValidationError ?? new AIOutputValidationError('AI provider returned invalid output.')
    );
  }

  async generateAgentTurn(request: AgentTurnRequest): Promise<AgentTurnResponse> {
    if (!this.options.apiKey) {
      throw new Error('OPENAI_API_KEY is not configured.');
    }

    const start = Date.now();
    const requestBody: Record<string, unknown> = {
      model: this.model,
      temperature: request.temperature ?? 0,
      max_tokens: request.maxTokens ?? 2048,
      stream: true,
      stream_options: { include_usage: true },
      messages: toOpenAIMessages(request.messages),
    };
    if (request.tools.length > 0) {
      requestBody.tools = request.tools;
      requestBody.tool_choice = 'auto';
    }
    // OpenAI-compatible reasoning models (e.g. DeepSeek via TokenRouter) emit tool_calls
    // reliably only when JSON response mode is not forced alongside tools.
    if (request.responseFormat === 'json_object' && request.tools.length === 0) {
      requestBody.response_format = { type: 'json_object' };
    }
    const effort =
      this.options.reasoningEffort ??
      (this.baseUrl.includes('tokenrouter') || this.model.includes('deepseek') ? 'low' : undefined);
    if (effort) {
      requestBody.reasoning_effort = effort;
    }

    let response: Response | null = null;
    let lastError: unknown;
    const maxAttempts = this.maxRetries + 1;
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      if (request.signal?.aborted) throw new Error('AI request cancelled.');
      try {
        response = await this.fetchImpl(`${this.baseUrl}/chat/completions`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${this.options.apiKey}`,
          },
          body: JSON.stringify(requestBody),
          signal: request.signal ?? AbortSignal.timeout(this.timeoutMs),
        });
        if (
          response.ok ||
          (response.status !== 429 && response.status < 500) ||
          attempt === maxAttempts - 1
        ) {
          break;
        }
      } catch (err) {
        lastError = err;
        const msg = err instanceof Error ? `${err.name} ${err.message}` : String(err);
        const transient = /timeout|abort|econnreset|fetch failed|network/i.test(msg);
        if (request.signal?.aborted || !transient || attempt === maxAttempts - 1) {
          throw err;
        }
      }
      const waitMs = this.retryDelayMs(attempt, response);
      await new Promise((resolve, reject) => {
        if (request.signal?.aborted) {
          reject(new Error('AI request cancelled.'));
          return;
        }
        const timer = setTimeout(resolve, waitMs);
        const onAbort = () => {
          clearTimeout(timer);
          reject(new Error('AI request cancelled.'));
        };
        request.signal?.addEventListener('abort', onAbort, { once: true });
        setTimeout(() => request.signal?.removeEventListener('abort', onAbort), waitMs + 10);
      });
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

    const contentType = response.headers.get('content-type') ?? '';
    let content = '';
    let rawToolCalls: OpenAIResponseToolCall[] = [];
    let usage: OpenAIChatCompletionResponse['usage'];

    if (!contentType.includes('text/event-stream')) {
      // Defensive fallback for OpenAI-compatible servers that ignore `stream: true`.
      const json = (await response.json()) as OpenAIChatCompletionResponse;
      const message = json.choices?.[0]?.message;
      content = message?.content ?? '';
      rawToolCalls = message?.tool_calls ?? [];
      usage = json.usage;
      if (content) request.onContentDelta?.(content);
    } else {
      if (!response.body) {
        throw new AIOutputValidationError('AI provider returned an empty stream.');
      }
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      const pendingTools = new Map<
        number,
        { id: string; type: 'function'; function: { name: string; arguments: string } }
      >();

      const processLine = (line: string) => {
        const trimmed = line.trim();
        if (!trimmed.startsWith('data:')) return;
        const data = trimmed.slice(5).trim();
        if (!data || data === '[DONE]') return;
        let parsed: {
          choices?: Array<{
            finish_reason?: string | null;
            delta?: {
              content?: string | null;
              tool_calls?: Array<{
                index?: number;
                id?: string;
                type?: string;
                function?: { name?: string; arguments?: string };
              }>;
            };
          }>;
          usage?: OpenAIChatCompletionResponse['usage'];
        };
        try {
          parsed = JSON.parse(data);
        } catch {
          return;
        }
        if (parsed.usage) usage = parsed.usage;
        const delta = parsed.choices?.[0]?.delta;
        if (!delta) return;
        if (typeof delta.content === 'string' && delta.content.length > 0) {
          content += delta.content;
          request.onContentDelta?.(delta.content);
        }
        if (Array.isArray(delta.tool_calls)) {
          for (const call of delta.tool_calls) {
            const index = typeof call.index === 'number' ? call.index : 0;
            let acc = pendingTools.get(index);
            if (!acc) {
              acc = { id: '', type: 'function', function: { name: '', arguments: '' } };
              pendingTools.set(index, acc);
            }
            if (typeof call.id === 'string' && call.id) acc.id = call.id;
            if (typeof call.function?.name === 'string' && call.function.name) {
              acc.function.name += call.function.name;
            }
            if (typeof call.function?.arguments === 'string') {
              acc.function.arguments += call.function.arguments;
            }
          }
        }
      };

      try {
        while (true) {
          if (request.signal?.aborted) throw new Error('AI request cancelled.');
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          let newlineIndex = buffer.indexOf('\n');
          while (newlineIndex >= 0) {
            const line = buffer.slice(0, newlineIndex).replace(/\r$/, '');
            buffer = buffer.slice(newlineIndex + 1);
            processLine(line);
            newlineIndex = buffer.indexOf('\n');
          }
        }
        buffer += decoder.decode();
        if (buffer.trim()) processLine(buffer);
      } finally {
        reader.releaseLock();
      }
      rawToolCalls = [...pendingTools.entries()]
        .sort(([left], [right]) => left - right)
        .map(([, call]) => call);
    }

    const toolCalls: AgentToolCall[] = rawToolCalls
      .filter((call) => typeof call.function?.name === 'string' && call.function.name.length > 0)
      .map((call, index) => ({
        id: call.id || `tool-${Date.now()}-${index}`,
        type: 'function' as const,
        function: {
          name: call.function!.name!,
          arguments: call.function!.arguments || '{}',
        },
      }));

    if (!content && toolCalls.length === 0) {
      throw new AIOutputValidationError('AI provider returned empty message content.');
    }

    const inputTokens = usage?.prompt_tokens ?? 0;
    const outputTokens = usage?.completion_tokens ?? 0;
    const totalTokens = usage?.total_tokens ?? inputTokens + outputTokens;

    return {
      providerId: this.providerId,
      model: this.model,
      content: content || null,
      toolCalls,
      durationMs: Math.max(1, Date.now() - start),
      tokenUsage: { inputTokens, outputTokens, totalTokens },
      estimatedCostUsd: this.model.includes('free')
        ? 0
        : Math.round(((inputTokens * 0.00015 + outputTokens * 0.0006) / 1000) * 1e6) / 1e6,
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
