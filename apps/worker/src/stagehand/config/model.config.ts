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

type StagehandContentBlock = {
  type: string;
  text?: string;
  id?: string;
  name?: string;
  input?: Record<string, unknown>;
  toolUseId?: string;
  content?: Array<{ type: string; text?: string }>;
};

function extractMessageContent(
  content: string | StagehandContentBlock | StagehandContentBlock[],
): string {
  if (typeof content === 'string') return content;
  const blocks = Array.isArray(content) ? content : [content];
  const parts: string[] = [];
  for (const c of blocks) {
    if (c.type === 'text' && typeof c.text === 'string') {
      parts.push(c.text);
    } else if (c.type === 'tool_use' && c.name) {
      parts.push(`Tool call ${c.name}: ${JSON.stringify(c.input ?? {})}`);
    } else if (c.type === 'tool_result' && Array.isArray(c.content)) {
      const inner = c.content
        .filter((b) => b.type === 'text' && typeof b.text === 'string')
        .map((b) => b.text)
        .join('\n');
      if (inner) parts.push(inner);
    }
  }
  return parts.join('\n');
}

function parseModelJson(raw: string): Record<string, unknown> {
  const withoutThink = raw.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
  const candidates = [withoutThink];

  const fenceMatch = withoutThink.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
  if (fenceMatch?.[1]) {
    candidates.push(fenceMatch[1].trim());
  }

  const firstBrace = withoutThink.indexOf('{');
  const lastBrace = withoutThink.lastIndexOf('}');
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    candidates.push(withoutThink.slice(firstBrace, lastBrace + 1));
  }

  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate);
      if (parsed && typeof parsed === 'object') {
        return parsed as Record<string, unknown>;
      }
    } catch {
      // try next candidate
    }
  }

  throw new Error(
    `Stagehand ClientLLM received non-JSON structured output: ${withoutThink.slice(0, 180)}`,
  );
}

/**
 * Creates a Stagehand V4 ClientLLM adapter for custom OpenAI-compatible endpoints
 * (such as TokenRouter with deepseek/deepseek-v4.1-flash-1017-free) while keeping
 * Stagehand browser model config separate from ProductTruth Intelligence AI config.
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
        const text = extractMessageContent(
          msg.content as string | StagehandContentBlock | StagehandContentBlock[],
        );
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

      const tools =
        'tools' in request && Array.isArray(request.tools) && request.tools.length > 0
          ? request.tools.map((t) => ({
              type: 'function' as const,
              function: {
                name: t.name,
                ...(t.description ? { description: t.description } : {}),
                parameters: t.inputSchema,
              },
            }))
          : undefined;

      const body: Record<string, unknown> = {
        model: params.modelName,
        temperature: request.temperature ?? 0,
        max_tokens: 4096,
        messages,
        ...(isJsonSchema ? { response_format: { type: 'json_object' } } : {}),
        ...(tools ? { tools } : {}),
      };
      if (baseUrl.includes('tokenrouter') || params.modelName.includes('deepseek')) {
        body.reasoning_effort = 'low';
      }

      let response: Response | null = null;
      let lastError: unknown;
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          response = await fetch(`${baseUrl}/chat/completions`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${params.apiKey}`,
            },
            body: JSON.stringify(body),
            signal: AbortSignal.timeout(timeoutMs),
          });
          if (response.ok || (response.status !== 429 && response.status < 500) || attempt === 2) {
            break;
          }
        } catch (err) {
          lastError = err;
          const errMsg = err instanceof Error ? `${err.name} ${err.message}` : String(err);
          const transient = /timeout|abort|econnreset|fetch failed|network/i.test(errMsg);
          if (!transient || attempt === 2) {
            throw err;
          }
        }
        await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
      }

      if (!response) {
        throw lastError instanceof Error
          ? lastError
          : new Error('Stagehand ClientLLM fetch failed.');
      }

      if (!response.ok) {
        const err = await response.text().catch(() => '');
        throw new Error(`Stagehand ClientLLM HTTP ${response.status}: ${err.slice(0, 250)}`);
      }

      const json = (await response.json()) as OpenAIChatResponse;
      const msg = json.choices?.[0]?.message;
      const contentText = msg?.content ?? '';
      const toolCalls = msg?.tool_calls ?? [];
      const usage = {
        inputTokens: json.usage?.prompt_tokens ?? 0,
        outputTokens: json.usage?.completion_tokens ?? 0,
        totalTokens: json.usage?.total_tokens ?? 0,
      };

      if (isJsonSchema) {
        const parsed = parseModelJson(contentText);
        return {
          role: 'assistant' as const,
          content: [{ type: 'text' as const, text: JSON.stringify(parsed) }],
          outputFormat: 'json_schema' as const,
          structuredContent: parsed as Record<string, never>,
          usage,
        };
      }

      if (toolCalls.length > 0) {
        const blocks = [
          ...(contentText ? [{ type: 'text' as const, text: contentText }] : []),
          ...toolCalls.map((tc) => ({
            type: 'tool_use' as const,
            id: tc.id,
            name: tc.function.name,
            input: parseModelJson(tc.function.arguments || '{}') as Record<string, never>,
          })),
        ];
        return {
          role: 'assistant' as const,
          content: blocks,
          outputFormat: 'text' as const,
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
