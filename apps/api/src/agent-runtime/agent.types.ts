import type { AIProvider, AgentToolCall } from '@producttruth/ai-contracts';
import type {
  AssistantConversationRow,
  AssistantMessageRow,
  ProductAspectSummaryRow,
  TruthScoreRow,
} from '@producttruth/database-types';
import type { Marketplace } from '@producttruth/shared-contracts';
import type { MemoryManager } from '@producttruth/hermes-memory';
import type { EvidenceCoverage, EvidenceReviewRecord } from '../evidence/evidence.types';

export type VerifiedCitation = Omit<EvidenceReviewRecord, 'overlap'>;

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
      replace?: boolean;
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
  currentProductIds?: string[];
  currentQuestion?: string;
}

export interface RegisteredAgentTool {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  timeoutMs?: number;
  maxOutputChars?: number;
  authorize?: (ctx: ToolExecutionContext) => boolean | { allowed: boolean; reason?: string };
  execute: (
    args: Record<string, unknown>,
    ctx: ToolExecutionContext,
  ) => Promise<{
    success: boolean;
    summary: string;
    output: string;
    evidence?: EvidenceReviewRecord[];
    productIds?: string[];
  }>;
}

export type GroundingContextCandidate = EvidenceReviewRecord;

export interface RunAgentTurnParams {
  userId: string;
  userRole: string;
  conversation: AssistantConversationRow;
  productIds: string[];
  question: string;
  sourceIds: Marketplace[];
  sourceSelection: 'automatic' | 'selected';
  aiProvider: AIProvider;
  localAnswer?: string;
  direct?: boolean;
  memoryOff?: boolean;
  requestId?: string;
  trace?: string[];
  workflowEvents?: AgentExecutedToolEvent[];
  context?: string;
  candidateReviews: GroundingContextCandidate[];
  aspectStats: ProductAspectSummaryRow[];
  truthScores: TruthScoreRow[];
  evidenceCoverage?: EvidenceCoverage[];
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
