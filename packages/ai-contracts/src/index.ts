import type { z } from 'zod';

export type AITaskType =
  | 'SENTIMENT_CLASSIFICATION'
  | 'ASPECT_EXTRACTION'
  | 'SUSPICIOUS_PATTERN_ANALYSIS'
  | 'ASSISTANT_RESPONSE';

export interface StructuredAIRequest<T> {
  taskType: AITaskType;
  promptVersion: string;
  systemInstruction: string;
  userPayload: string;
  schema: z.ZodType<T>;
  maxTokens?: number;
  temperature?: number;
}

export interface StructuredAIResult<T> {
  providerId: string;
  model: string;
  promptVersion: string;
  taskType: AITaskType;
  data: T;
  durationMs: number;
  tokenUsage?: {
    inputTokens: number;
    outputTokens: number;
    totalTokens: number;
  };
  estimatedCostUsd?: number;
  validationStatus: 'VALID';
}

export interface AIProviderHealth {
  providerId: string;
  healthy: boolean;
  mode: 'mock' | 'live';
  message: string;
  checkedAt: string;
}

export interface AIProviderTelemetrySnapshot {
  providerId: string;
  requests: number;
  successes: number;
  failures: number;
  retries: number;
  http429: number;
  http5xx: number;
  timeouts: number;
  malformed: number;
  fallbackCount?: number;
  totalLatencyMs: number;
  latenciesMs: number[];
}

export interface AgentChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | null;
  name?: string;
  tool_call_id?: string;
  tool_calls?: AgentToolCall[];
}

export interface AgentToolCall {
  id: string;
  type: 'function';
  function: {
    name: string;
    arguments: string;
  };
}

export interface AgentToolDefinition {
  type: 'function';
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
}

export interface AgentTurnRequest {
  promptVersion: string;
  messages: AgentChatMessage[];
  tools: AgentToolDefinition[];
  temperature?: number;
  maxTokens?: number;
  signal?: AbortSignal;
  responseFormat?: 'json_object';
  /** Receives raw streamed assistant content chunks as the model produces them. */
  onContentDelta?: (delta: string) => void;
}

export interface AgentTurnResponse {
  providerId: string;
  model: string;
  content: string | null;
  toolCalls: AgentToolCall[];
  durationMs: number;
  tokenUsage: {
    inputTokens: number;
    outputTokens: number;
    totalTokens: number;
  };
  estimatedCostUsd: number;
}

export interface AIProvider {
  readonly providerId: string;

  generateStructured<T>(request: StructuredAIRequest<T>): Promise<StructuredAIResult<T>>;

  generateAgentTurn?(request: AgentTurnRequest): Promise<AgentTurnResponse>;

  getTelemetrySnapshot?(): AIProviderTelemetrySnapshot;

  healthCheck(): Promise<AIProviderHealth>;
}

export * from './schemas/intelligence.schemas.js';
export * from './prompts/prompt-templates.js';
export * from './providers/mock-ai.provider.js';
export * from './providers/openai-compatible.provider.js';
export * from './providers/gemini.provider.js';
export * from './providers/fallback-ai.provider.js';
export * from './tasks/intelligence-pipeline.js';
