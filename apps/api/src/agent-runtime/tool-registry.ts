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
      const boundedOutput =
        res.output.length > MAX_TOOL_OUTPUT_CHARS
          ? `${res.output.slice(0, MAX_TOOL_OUTPUT_CHARS)}\n...[truncated]`
          : res.output;
      return {
        success: res.success,
        summary: res.summary,
        output: boundedOutput,
        durationMs: Math.max(1, Date.now() - start),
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
