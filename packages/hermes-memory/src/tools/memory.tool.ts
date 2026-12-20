import type { MemoryManager } from '../manager/memory.manager.js';
import {
  MemoryToolInputSchema,
  type MemoryAction,
  type MemoryOperationInput,
  type MemoryTarget,
  type MemoryToolResponse,
  type SessionSearchMatch,
} from '../types.js';

export interface MemoryToolSchemaDefinition {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export function getMemoryToolSchema(options: {
  memoryEnabled: boolean;
  userProfileEnabled: boolean;
}): MemoryToolSchemaDefinition | null {
  if (!options.memoryEnabled && !options.userProfileEnabled) {
    return null;
  }

  const allowedTargets: MemoryTarget[] = [];
  if (options.memoryEnabled) allowedTargets.push('memory');
  if (options.userProfileEnabled) allowedTargets.push('user');

  return {
    name: 'memory',
    description:
      'View, save, update, or delete compact durable entries in curated memory stores (memory = agent notes, user = user preferences/profile). Writes persist immediately across restarts; the prompt snapshot updates at the next session.',
    parameters: {
      type: 'object',
      properties: {
        target: {
          type: 'string',
          enum: allowedTargets,
          description: 'Required target store: "memory" or "user".',
        },
        operations: {
          type: 'array',
          description:
            'Ordered operations applied atomically against the character budget: view, add, patch (unique old_text span + content), remove (unique old_text).',
          items: {
            type: 'object',
            properties: {
              action: { type: 'string', enum: ['view', 'add', 'patch', 'remove'] },
              old_text: { type: 'string' },
              content: { type: 'string' },
            },
            required: ['action'],
          },
        },
        action: { type: 'string', enum: ['view', 'add', 'patch', 'remove'] },
        old_text: { type: 'string' },
        content: { type: 'string' },
      },
      required: ['target'],
    },
  };
}

export async function executeMemoryToolCall(params: {
  manager: MemoryManager;
  args: unknown;
  writeApproval?: boolean;
  author?: string;
  origin?: string;
}): Promise<MemoryToolResponse> {
  const raw = (params.args ?? {}) as Record<string, unknown>;
  if (!raw.target || (raw.target !== 'memory' && raw.target !== 'user')) {
    return {
      success: false,
      error: "Missing or invalid 'target'. Provide top-level target='memory' or target='user'.",
    };
  }

  const parsed = MemoryToolInputSchema.safeParse(raw);
  if (!parsed.success) {
    return {
      success: false,
      error: `Invalid memory arguments: ${parsed.error.issues.map((i) => i.message).join('; ')}`,
    };
  }

  const data = parsed.data;
  if (!params.manager.store.targetEnabled(data.target)) {
    return {
      success: false,
      error: `The '${data.target}' memory store is disabled.`,
    };
  }

  if (data.action === 'view' && (!data.operations || data.operations.length === 0)) {
    params.manager.store.loadFromDisk();
    return {
      success: true,
      target: data.target,
      message: `Loaded ${data.target} memory store.`,
      usage: params.manager.store.usageString(data.target),
      usedChars: params.manager.store.usedCharsFor(data.target),
      limitChars: params.manager.store.limitFor(data.target),
      current_entries: params.manager.store.entriesFor(data.target),
    };
  }

  let ops: Array<{ action: Exclude<MemoryAction, 'view'>; content?: string; old_text?: string }>;

  if (data.operations && data.operations.length > 0) {
    for (const op of data.operations) {
      if (op.target && op.target !== data.target) {
        return {
          success: false,
          error: `Operation target '${op.target}' conflicts with top-level target '${data.target}'. Use separate calls per store.`,
        };
      }
      if (op.action === 'view') {
        params.manager.store.loadFromDisk();
        return {
          success: true,
          target: data.target,
          message: `Loaded ${data.target} memory store.`,
          usage: params.manager.store.usageString(data.target),
          usedChars: params.manager.store.usedCharsFor(data.target),
          limitChars: params.manager.store.limitFor(data.target),
          current_entries: params.manager.store.entriesFor(data.target),
        };
      }
    }
    ops = data.operations.map((op: MemoryOperationInput) => ({
      action: op.action as Exclude<MemoryAction, 'view'>,
      content: op.content ?? op.new_text,
      old_text: op.old_text,
    }));
  } else if (data.action) {
    ops = [
      {
        action: data.action as Exclude<MemoryAction, 'view'>,
        content: data.content ?? data.new_text,
        old_text: data.old_text,
      },
    ];
  } else {
    return {
      success: false,
      error: 'Provide either "operations" array or single "action" (view, add, patch, remove).',
    };
  }

  return params.manager.mutateStore({
    target: data.target,
    operations: ops,
    writeApproval: params.writeApproval,
    author: params.author,
    origin: params.origin,
  });
}

export interface SessionTranscriptSource {
  searchUserConversations(params: {
    userId: string;
    query: string;
    limit?: number;
  }): Promise<SessionSearchMatch[]>;
}

export function getSessionSearchToolSchema(): MemoryToolSchemaDefinition {
  return {
    name: 'session_search',
    description:
      'Search your past conversations (exact historical messages, never summarized away) by keyword.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Keywords or phrase to search in past messages.' },
        limit: { type: 'number', description: 'Maximum matching snippets (1..20).' },
      },
      required: ['query'],
    },
  };
}
