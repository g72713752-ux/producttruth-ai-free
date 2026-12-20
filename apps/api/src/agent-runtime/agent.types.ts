import type { AIProvider, AgentToolCall } from '@producttruth/ai-contracts';
import type {
  AssistantConversationRow,
  AssistantMessageRow,
  ProductAspectSummaryRow,
  TruthScoreRow,
} from '@producttruth/database-types';
import type { MemoryManager } from '@producttruth/hermes-memory';

export interface VerifiedCitation {
  reviewId: string;
  rating: number | null;
  reviewDate: string | null;
  productName?: string;
  snippet: string;
}

export interface AgentExecutedToolEvent {
  toolCallId: string;
  name: string;
  success: boolean;
  summary: string;
  durationMs: number;
}

export type AgentStreamEvent =
  | {
      type: 'run_started';
      runId: string;
      conversationId: string;
      ts: string;
    }
  | {
      type: 'tool_call_started';
      runId: string;
      toolCallId: string;
      name: string;
      ts: string;
    }
  | {
      type: 'tool_call_finished';
      runId: string;
      toolCallId: string;
      name: string;
      success: boolean;
      summary: string;
      durationMs: number;
      ts: string;
    }
  | {
      type: 'assistant_delta';
      runId: string;
      delta: string;
    }
  | {
      type: 'assistant_completed';
      runId: string;
      conversationId: string;
      message: AssistantMessageRow;
      verifiedCitations: VerifiedCitation[];
      insufficientEvidence: boolean;
      memoryNotice: string | null;
      toolEvents: AgentExecutedToolEvent[];
    }
  | {
      type: 'run_failed';
      runId: string;
      error: string;
    }
  | {
      type: 'run_cancelled';
      runId: string;
      reason: string;
    };

export interface ToolExecutionContext {
  userId: string;
  userRole: string;
  conversationId: string;
  runId: string;
  signal: AbortSignal;
  manager: MemoryManager;
  defaultToolTimeoutMs: number;
  allowedOrigins?: string[];
}

export interface RegisteredAgentTool {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  timeoutMs?: number;
  authorize?: (ctx: ToolExecutionContext) => boolean | { allowed: boolean; reason?: string };
  execute: (
    args: Record<string, unknown>,
    ctx: ToolExecutionContext,
  ) => Promise<{
    success: boolean;
    summary: string;
    output: string;
  }>;
}

export interface GroundingContextCandidate {
  reviewId: string;
  rating: number | null;
  reviewDate: string | null;
  productName?: string;
  snippet: string;
  overlap: number;
}

export interface RunAgentTurnParams {
  userId: string;
  userRole: string;
  conversation: AssistantConversationRow;
  productIds: string[];
  question: string;
  aiProvider: AIProvider;
  candidateReviews: GroundingContextCandidate[];
  aspectStats: ProductAspectSummaryRow[];
  truthScores: TruthScoreRow[];
  idempotencyKey?: string;
  allowedOrigins?: string[];
  signal?: AbortSignal;
  onEvent?: (event: AgentStreamEvent) => void;
}

export interface RunAgentTurnResult {
  runId: string;
  conversationId: string;
  message: AssistantMessageRow;
  verifiedCitations: VerifiedCitation[];
  insufficientEvidence: boolean;
  memoryNotice: string | null;
  toolEvents: AgentExecutedToolEvent[];
  idempotentReplay?: boolean;
  assistantToolCallTrace?: AgentToolCall[];
}
