import Ajv from 'ajv';
const validator = new Ajv({ strict: false, ownProperties: true });
import type { AgentToolCall, AgentToolDefinition } from '@producttruth/ai-contracts';
import type { RegisteredAgentTool, ToolExecutionContext } from './agent.types';

const MAX_TOOL_OUTPUT_CHARS = 12_000;

export class ToolRegistry {
  private readonly tools = new Map<string, RegisteredAgentTool>();

  register(tool: RegisteredAgentTool): void {
    if (this.tools.has(tool.name)) {
      throw new Error(`Duplicate agent tool registration rejected: "${tool.name}".`);
    }
    this.tools.set(tool.name, tool);
  }

  disable(name: string) {
    this.tools.delete(name);
  }
  has(name: string): boolean {
    return this.tools.has(name);
  }

  getToolDefinitions(): AgentToolDefinition[] {
    return Array.from(this.tools.values()).map((tool) => ({
      type: 'function' as const,
      function: {
        name: tool.name,
        description: tool.description,
        parameters: tool.parameters,
      },
    }));
  }

  async execute(
    call: AgentToolCall,
    ctx: ToolExecutionContext,
  ): Promise<{
    success: boolean;
    summary: string;
    output: string;
    durationMs: number;
    evidence?: import('../evidence/evidence.types').EvidenceReviewRecord[];
    productIds?: string[];
  }> {
    const start = Date.now();
    const tool = this.tools.get(call.function.name);
    if (!tool) {
      return {
        success: false,
        summary: `Unknown tool "${call.function.name}"`,
        output: JSON.stringify({
          success: false,
          error: `Tool "${call.function.name}" is not registered or unavailable.`,
        }),
        durationMs: Math.max(1, Date.now() - start),
      };
    }

    if (ctx.signal.aborted) {
      return {
        success: false,
        summary: `Tool "${tool.name}" cancelled before execution`,
        output: JSON.stringify({
          success: false,
          error: 'Cancelled before tool execution.',
        }),
        durationMs: Math.max(1, Date.now() - start),
      };
    }

    if (tool.authorize) {
      const verdict = tool.authorize(ctx);
      const allowed = typeof verdict === 'boolean' ? verdict : verdict.allowed;
      if (!allowed) {
        const reason =
          typeof verdict === 'object' && verdict.reason
            ? verdict.reason
            : `Not authorized to invoke "${tool.name}".`;
        return {
          success: false,
          summary: reason,
          output: JSON.stringify({ success: false, error: reason }),
          durationMs: Math.max(1, Date.now() - start),
        };
      }
    }

    let parsedArgs: Record<string, unknown>;
    try {
      const parsed = JSON.parse(call.function.arguments || '{}') as unknown;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('Tool arguments must be a JSON object.');
      }
      if (call.function.arguments.length > 16000 || !validator.validate(tool.parameters, parsed))
        throw Error('Arguments do not match the registered schema.');
      parsedArgs = parsed as Record<string, unknown>;
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Invalid JSON arguments.';
      return {
        success: false,
        summary: `Invalid tool arguments: ${msg}`,
        output: JSON.stringify({ success: false, error: `Invalid arguments: ${msg}` }),
        durationMs: Math.max(1, Date.now() - start),
      };
    }

    const timeoutMs = tool.timeoutMs ?? ctx.defaultToolTimeoutMs;
    let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
    let abortListener: (() => void) | undefined;

    try {
      const timeoutPromise = new Promise<never>((_, reject) => {
        timeoutHandle = setTimeout(() => {
          reject(new Error(`Tool "${tool.name}" timed out after ${timeoutMs}ms.`));
        }, timeoutMs);
        abortListener = () => {
          reject(new Error(`Tool "${tool.name}" was cancelled.`));
        };
        ctx.signal.addEventListener('abort', abortListener, { once: true });
      });

      const res = await Promise.race([tool.execute(parsedArgs, ctx), timeoutPromise]);
      if (
        typeof res.success !== 'boolean' ||
        typeof res.output !== 'string' ||
        typeof res.summary !== 'string'
      )
        throw Error('Malformed tool response');
      const maxOutputChars = tool.maxOutputChars ?? MAX_TOOL_OUTPUT_CHARS;
      const boundedOutput =
        res.output.length > maxOutputChars
          ? `${res.output.slice(0, maxOutputChars)}\n...[truncated]`
          : res.output;
      return {
        success: res.success,
        summary: res.summary,
        output: boundedOutput,
        durationMs: Math.max(1, Date.now() - start),
        ...(res.evidence?.length ? { evidence: res.evidence } : {}),
        ...(res.productIds?.length ? { productIds: res.productIds } : {}),
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return {
        success: false,
        summary: message.slice(0, 200),
        output: JSON.stringify({ success: false, error: message }),
        durationMs: Math.max(1, Date.now() - start),
      };
    } finally {
      if (timeoutHandle) clearTimeout(timeoutHandle);
      if (abortListener) ctx.signal.removeEventListener('abort', abortListener);
    }
  }
}

import { z } from 'zod';
import type { AgentExecutedToolEvent, AgentStreamEvent } from './agent.types';
// Workflow operations use typed results, never the model-facing truncated JSON channel.
const read = {
  risk: 'read',
  attempts: 2,
  timeout: 8000,
  attribution: true,
  idempotent: true,
} as const;
export const operations = {
  evidence: {
    ...read,
    description: 'Read marketplace reviews for an authorized product selection',
    args: z
      .object({
        source: z.enum(['amazon', 'flipkart']),
        sample: z.boolean(),
        ids: z.array(z.string().uuid()).max(4),
      })
      .strict(),
    output: z
      .array(
        z.object({
          reviewId: z.string().min(1),
          sourceId: z.enum(['amazon', 'flipkart']),
          isSample: z.boolean(),
          snippet: z.string(),
        }),
      )
      .max(64),
  },
  session_search: {
    ...read,
    description: 'Search the current owner’s previous messages',
    args: z.object({ query: z.string().trim().min(1).max(1000) }).strict(),
    output: z.array(z.object({ conversationId: z.string(), snippet: z.string() })),
  },
  memory: {
    ...read,
    description: 'Save an explicit personal preference',
    risk: 'explicit-write',
    attempts: 1,
    attribution: false,
    args: z.object({ content: z.string().trim().min(1).max(350) }).strict(),
    output: z.object({ success: z.boolean() }),
  },
};
export class WorkflowTools {
  readonly events: AgentExecutedToolEvent[] = [];
  private calls = 0;
  constructor(
    private owner: string,
    private runId: string,
    private signal: AbortSignal,
    private emit?: (event: AgentStreamEvent) => void,
  ) {}
  async call<T>(
    name: keyof typeof operations,
    owner: string,
    args: unknown,
    execute: () => Promise<T>,
  ): Promise<T> {
    const op = operations[name];
    if (owner !== this.owner || ++this.calls > 8 || !op.args.safeParse(args).success)
      throw Error('Operation denied');
    const toolCallId = crypto.randomUUID(),
      runId = this.runId,
      start = Date.now();
    let success = false;
    this.emit?.({
      type: 'tool_call_started',
      name,
      runId,
      toolCallId,
      ts: new Date().toISOString(),
    });
    try {
      for (let i = 0; i < op.attempts; i++) {
        this.signal.throwIfAborted();
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          const result = await Promise.race([
            execute(),
            new Promise<never>((_, reject) => {
              timer = setTimeout(() => reject(Error('Operation timed out')), op.timeout);
            }),
          ]);
          op.output.parse(result);
          this.signal.throwIfAborted();
          success = true;
          return result;
        } catch (e) {
          if (this.signal.aborted || i + 1 === op.attempts || e instanceof z.ZodError) throw e;
        } finally {
          clearTimeout(timer);
        }
      }
      throw Error('Retry budget exhausted');
    } finally {
      const event = {
        toolCallId,
        name,
        success,
        durationMs: Date.now() - start,
        summary: success ? op.description : 'Operation failed',
      };
      this.events.push(event);
      this.emit?.({ type: 'tool_call_finished', runId, ...event, ts: new Date().toISOString() });
    }
  }
}
