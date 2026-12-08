import type { ClientLLM, ModelConfig } from '@browserbasehq/stagehand';
import type { StagehandRuntimeConfig } from './stagehand.config.js';

export type StagehandModelSelection = ModelConfig | ClientLLM | undefined;

interface OpenAIChatResponse {
  choices?: Array<{
    message?: {
      content?: string | null;
      tool_calls?: Array<{
        id: string;
        function: { name: string; arguments: string };
      }>;
    };
    finish_reason?: string | null;
  }>;
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    total_tokens?: number;
  };
}

function extractMessageText(
  content: string | { type: string; text?: string } | Array<{ type: string; text?: string }>,
): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .filter((c) => c.type === 'text' && typeof c.text === 'string')
      .map((c) => c.text)
      .join('\n');
  }
  return content.type === 'text' && typeof content.text === 'string' ? content.text : '';
}

function stripJsonFences(raw: string): string {
  let cleaned = raw.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
  const match = cleaned.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  if (match?.[1]) {
    cleaned = match[1].trim();
  }
  return cleaned;
}

/**
 * Creates a Stagehand V4 ClientLLM adapter for custom OpenAI-compatible endpoints
 * (such as TokenRouter) without mixing Stagehand AI config with ProductTruth AI config.
 */
export function createOpenAICompatibleClientLLM(params: {
  baseUrl: string;
  apiKey: string;
  modelName: string;
  timeoutMs?: number;
}): ClientLLM {
  const baseUrl = params.baseUrl.replace(/\/$/, '');
  const timeoutMs = params.timeoutMs ?? 60000;

  return {
    async generate(request) {
      const messages: Array<{ role: string; content: string }> = [];
      if (request.systemPrompt) {
        messages.push({ role: 'system', content: request.systemPrompt });
      }
      for (const msg of request.messages) {
        const text = extractMessageText(msg.content as Array<{ type: string; text?: string }>);
        if (text) {
          messages.push({ role: msg.role, content: text });
        }
      }

      const isJsonSchema =
        'responseFormat' in request && request.responseFormat?.type === 'json_schema';

      if (isJsonSchema && request.responseFormat?.type === 'json_schema') {
        messages.unshift({
          role: 'system',
          content: `Return ONLY valid JSON matching schema "${request.responseFormat.name}": ${JSON.stringify(request.responseFormat.schema)}`,
        });
      }

      const body: Record<string, unknown> = {
        model: params.modelName,
        temperature: request.temperature ?? 0,
        max_tokens: 4096,
        messages,
        ...(isJsonSchema ? { response_format: { type: 'json_object' } } : {}),
      };
      if (baseUrl.includes('tokenrouter') || params.modelName.includes('deepseek')) {
        body.reasoning_effort = 'low';
      }

      const response = await fetch(`${baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${params.apiKey}`,
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });

      if (!response.ok) {
        const err = await response.text().catch(() => '');
        throw new Error(`Stagehand ClientLLM HTTP ${response.status}: ${err.slice(0, 250)}`);
      }

      const json = (await response.json()) as OpenAIChatResponse;
      const contentText = json.choices?.[0]?.message?.content ?? '';
      const usage = {
        inputTokens: json.usage?.prompt_tokens ?? 0,
        outputTokens: json.usage?.completion_tokens ?? 0,
        totalTokens: json.usage?.total_tokens ?? 0,
      };

      if (isJsonSchema) {
        const parsed = JSON.parse(stripJsonFences(contentText)) as Record<string, unknown>;
        return {
          role: 'assistant' as const,
          content: [{ type: 'text' as const, text: JSON.stringify(parsed) }],
          outputFormat: 'json_schema' as const,
          structuredContent: parsed as Record<string, never>,
          usage,
        };
      }

      return {
        role: 'assistant' as const,
        content: [{ type: 'text' as const, text: contentText }],
        outputFormat: 'text' as const,
        usage,
      };
    },
  };
}

export function buildStagehandModelConfig(config: StagehandRuntimeConfig): StagehandModelSelection {
  if (!config.modelName || !config.modelApiKey) {
    return undefined;
  }

  if (config.modelProvider === 'tokenrouter' || config.modelBaseUrl) {
    return createOpenAICompatibleClientLLM({
      baseUrl: config.modelBaseUrl || 'https://api.tokenrouter.com/v1',
      apiKey: config.modelApiKey,
      modelName: config.modelName,
      timeoutMs: config.pageTimeoutMs,
    });
  }

  const qualifiedName = config.modelName.includes('/')
    ? config.modelName
    : `${config.modelProvider || 'openai'}/${config.modelName}`;

  return {
    modelName: qualifiedName as ModelConfig['modelName'],
    apiKey: config.modelApiKey,
  };
}
