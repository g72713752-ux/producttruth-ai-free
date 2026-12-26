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

export type AgentStatusState = 'pending' | 'running' | 'completed' | 'failed' | 'cancelled';

export interface AgentOperationProgress {
  message?: string;
  current?: number;
  total?: number;
  unit?: string;
}
export type AgentEventType = 'status' | 'tool' | 'content' | 'done' | 'error';

export interface AgentStatusEvent {
  type: 'status';
  event_id: string;
  runId: string;
  conversationId: string;
  state: AgentStatusState;
  phase: string;
  text: string;
  timestamp: string;
  sequence?: number;
  toolCallId?: string;
  operation_id?: string;
  progress?: AgentOperationProgress;
}

export interface AgentToolEvent {
  type: 'tool';
  event_id: string;
  runId: string;
  conversationId: string;
  tool_id: string;
  operation_id?: string;
  tool_name: string;
  display_name: string;
  phase?: string;
  text?: string;
  state: 'running' | 'completed' | 'failed' | 'cancelled';
  timestamp: string;
  sequence?: number;
  duration_ms?: number;
}

export interface AgentContentEvent {
  type: 'content';
  event_id: string;
  runId: string;
  conversationId?: string;
  delta: string;
  replace?: boolean;
  timestamp: string;
  sequence?: number;
}

export interface AgentDoneEvent {
  type: 'done';
  event_id: string;
  runId: string;
  conversationId: string;
  message_id: string;
  timestamp: string;
  sequence?: number;
}

export interface AgentErrorEvent {
  type: 'error';
  event_id?: string;
  runId?: string;
  conversationId?: string;
  code?: string;
  message: string;
  statusCode?: number;
  timestamp?: string;
  sequence?: number;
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
    }
  | AgentStatusEvent
  | AgentToolEvent
  | AgentContentEvent
  | AgentDoneEvent
  | AgentErrorEvent;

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
  operationId?: string;
  reportProgress?: (progress: AgentOperationProgress) => void;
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
  agentEvents?: import('./agent-events').AgentEventEmitter;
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
