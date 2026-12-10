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

export interface AIProviderHealth {
  providerId: string;
  healthy: boolean;
  mode: 'mock' | 'live';
  message: string;
  checkedAt: string;
}

export interface AIProvider {
  readonly providerId: string;

  generateStructured<T>(request: StructuredAIRequest<T>): Promise<StructuredAIResult<T>>;

  healthCheck(): Promise<AIProviderHealth>;

  getTelemetrySnapshot?(): AIProviderTelemetrySnapshot;
}

export * from './schemas/intelligence.schemas.js';
export * from './prompts/prompt-templates.js';
export * from './providers/mock-ai.provider.js';
export * from './providers/openai-compatible.provider.js';
export * from './providers/gemini.provider.js';
export * from './providers/fallback-ai.provider.js';
export * from './tasks/intelligence-pipeline.js';
