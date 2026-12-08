import type {
  AIProvider,
  AIProviderHealth,
  StructuredAIRequest,
  StructuredAIResult,
} from '../index.js';
import { AIOutputValidationError } from './openai-compatible.provider.js';

export interface GeminiProviderOptions {
  apiKey: string;
  model?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

interface GeminiGenerateContentResponse {
  candidates?: Array<{
    content?: {
      parts?: Array<{ text?: string }>;
    };
  }>;
  usageMetadata?: {
    promptTokenCount?: number;
    candidatesTokenCount?: number;
    totalTokenCount?: number;
  };
}

export class GeminiAIProvider implements AIProvider {
  readonly providerId = 'gemini';
  private readonly model: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor(private readonly options: GeminiProviderOptions) {
    this.model = options.model ?? 'gemini-2.5-flash';
    this.timeoutMs = options.timeoutMs ?? 20000;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  async generateStructured<T>(request: StructuredAIRequest<T>): Promise<StructuredAIResult<T>> {
    if (!this.options.apiKey) {
      throw new Error('GEMINI_API_KEY is not configured.');
    }

    const start = Date.now();
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
      this.model,
    )}:generateContent?key=${encodeURIComponent(this.options.apiKey)}`;

    const response = await this.fetchImpl(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: request.systemInstruction }] },
        contents: [{ role: 'user', parts: [{ text: request.userPayload }] }],
        generationConfig: {
          temperature: request.temperature ?? 0,
          maxOutputTokens: request.maxTokens ?? 1800,
          responseMimeType: 'application/json',
        },
      }),
      signal: AbortSignal.timeout(this.timeoutMs),
    });

    if (!response.ok) {
      const errBody = await response.text().catch(() => '');
      throw new Error(`Gemini provider error ${response.status}: ${errBody.slice(0, 300)}`);
    }

    const json = (await response.json()) as GeminiGenerateContentResponse;
    const rawContent = json.candidates?.[0]?.content?.parts?.[0]?.text;
    if (!rawContent) {
      throw new AIOutputValidationError('Gemini provider returned empty response content.');
    }

    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(rawContent);
    } catch {
      throw new AIOutputValidationError('Gemini provider returned non-JSON content.');
    }

    const validated = request.schema.safeParse(parsedJson);
    if (!validated.success) {
      const details = validated.error.issues
        .map((i) => `${i.path.join('.')}: ${i.message}`)
        .join('; ');
      throw new AIOutputValidationError(`Gemini structured output failed validation: ${details}`);
    }

    const inputTokens = json.usageMetadata?.promptTokenCount ?? 0;
    const outputTokens = json.usageMetadata?.candidatesTokenCount ?? 0;
    const totalTokens = json.usageMetadata?.totalTokenCount ?? inputTokens + outputTokens;

    return {
      providerId: this.providerId,
      model: this.model,
      promptVersion: request.promptVersion,
      taskType: request.taskType,
      data: validated.data,
      durationMs: Math.max(1, Date.now() - start),
      tokenUsage: { inputTokens, outputTokens, totalTokens },
      validationStatus: 'VALID',
    };
  }

  async healthCheck(): Promise<AIProviderHealth> {
    return {
      providerId: this.providerId,
      healthy: Boolean(this.options.apiKey),
      mode: 'live',
      message: this.options.apiKey ? 'Gemini API key configured' : 'GEMINI_API_KEY missing',
      checkedAt: new Date().toISOString(),
    };
  }
}
