import { z } from 'zod/v4';

export type MemoryTarget = 'memory' | 'user';
export type MemoryAction = 'view' | 'add' | 'patch' | 'remove';

export const MemoryOperationSchema = z.object({
  action: z.enum(['view', 'add', 'patch', 'remove']),
  target: z.enum(['memory', 'user']).optional(),
  content: z.string().optional(),
  new_text: z.string().optional(),
  old_text: z.string().optional(),
});

export type MemoryOperationInput = z.infer<typeof MemoryOperationSchema>;

export const MemoryToolInputSchema = z.object({
  target: z.enum(['memory', 'user']),
  action: z.enum(['view', 'add', 'patch', 'remove']).optional(),
  content: z.string().optional(),
  new_text: z.string().optional(),
  old_text: z.string().optional(),
  operations: z.array(MemoryOperationSchema).optional(),
});

export type MemoryToolInput = z.infer<typeof MemoryToolInputSchema>;

export interface MemoryStoreConfig {
  dataDir: string;
  ownerId: string;
  profileId?: string;
  memoryCharLimit?: number;
  userCharLimit?: number;
  memoryEnabled?: boolean;
  userProfileEnabled?: boolean;
  writeApproval?: boolean;
}

export interface MemoryToolResponse {
  success: boolean;
  target?: MemoryTarget;
  message?: string;
  error?: string;
  usage?: string;
  usedChars?: number;
  limitChars?: number;
  current_entries?: string[];
  closest_entries?: string[];
  staged?: boolean;
  pending_id?: string;
  done?: boolean;
  drift_backup?: string;
}

export interface PendingMemoryWriteRecord {
  id: string;
  ownerId: string;
  profileId: string;
  target: MemoryTarget;
  summary: string;
  detail: string;
  author: string;
  origin: string;
  payload: {
    target: MemoryTarget;
    operations: Array<{
      action: MemoryAction;
      content?: string;
      old_text?: string;
      matched_entry?: string;
    }>;
  };
  createdAt: string;
}

export interface RecallStatus {
  providerLabel: string;
  count: number;
  glyph: string;
}

export interface ExternalProviderInitializeContext {
  ownerId: string;
  profileId: string;
  sessionId: string;
  storageDir: string;
  resumed?: boolean;
  messageCount?: number;
  onNotice?: (notice: {
    provider: string;
    message: string;
    level: 'info' | 'warning' | 'error';
  }) => void;
}

export interface ExternalMemoryToolSchema {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface ExternalMemoryProvider {
  readonly name: string;
  readonly displayName: string;
  isAvailable(): boolean;
  initialize(ctx: ExternalProviderInitializeContext): Promise<void>;
  systemPromptBlock?(): string | null;
  prefetch?(query: string, sessionId: string): Promise<string | null>;
  queuePrefetch?(query: string, sessionId: string): void;
  recallStatus?(): RecallStatus | null;
  getToolSchemas?(): ExternalMemoryToolSchema[];
  handleToolCall?(
    name: string,
    args: Record<string, unknown>,
    caller: { ownerId: string; profileId: string; sessionId: string },
  ): Promise<string>;
  syncTurn?(params: {
    userMessage: string;
    assistantMessage: string;
    sessionId: string;
    transcript?: Array<{ role: string; content: string }>;
  }): Promise<void>;
  onSessionEnd?(transcript: Array<{ role: string; content: string }>): Promise<void>;
  onPreCompress?(transcript: Array<{ role: string; content: string }>): Promise<void>;
  onMemoryWrite?(event: {
    target: MemoryTarget;
    action: MemoryAction;
    content?: string;
    oldText?: string;
  }): Promise<void>;
  shutdown(): Promise<void>;
}

export interface SessionSearchMatch {
  conversationId: string;
  title: string;
  role: string;
  snippet: string;
  createdAt: string;
}
