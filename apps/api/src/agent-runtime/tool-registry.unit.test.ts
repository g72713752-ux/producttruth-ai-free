import { describe, expect, it } from 'vitest';
import type { MemoryManager } from '@producttruth/hermes-memory';
import { ToolRegistry } from './tool-registry';

function createBaseCtx(signal = new AbortController().signal) {
  return {
    userId: 'user-1',
    userRole: 'user',
    conversationId: 'conv-1',
    runId: 'run-1',
    signal,
    manager: {} as MemoryManager,
    defaultToolTimeoutMs: 5000,
  };
}

describe('ToolRegistry', () => {
  it('rejects duplicate registrations, unknown tools, and invalid JSON arguments', async () => {
    const registry = new ToolRegistry();
    registry.register({
      name: 'echo',
      description: 'Echoes input',
      parameters: { type: 'object', properties: {} },
      execute: async (args) => ({
        success: true,
        summary: 'ok',
        output: JSON.stringify(args),
      }),
    });

    expect(() =>
      registry.register({
        name: 'echo',
        description: 'Duplicate',
        parameters: { type: 'object' },
        execute: async () => ({ success: true, summary: 'dup', output: 'dup' }),
      }),
    ).toThrow(/Duplicate/);

    const unknown = await registry.execute(
      { id: 'c1', type: 'function', function: { name: 'missing', arguments: '{}' } },
      createBaseCtx(),
    );
    expect(unknown.success).toBe(false);

    const invalidArgs = await registry.execute(
      { id: 'c2', type: 'function', function: { name: 'echo', arguments: '{bad' } },
      createBaseCtx(),
    );
    expect(invalidArgs.success).toBe(false);
    expect(invalidArgs.output).toContain('Invalid arguments');
  });

  it('enforces authorization, timeout, cancellation, and output truncation', async () => {
    const registry = new ToolRegistry();
    registry.register({
      name: 'restricted',
      description: 'Admin tool',
      parameters: { type: 'object' },
      authorize: (ctx) => ({ allowed: ctx.userRole === 'admin', reason: 'Admin required' }),
      execute: async () => ({ success: true, summary: 'ok', output: 'secret' }),
    });
    registry.register({
      name: 'big',
      description: 'Large output',
      parameters: { type: 'object' },
      execute: async () => ({ success: true, summary: 'big', output: 'x'.repeat(20_000) }),
    });
    registry.register({
      name: 'slow',
      description: 'Slow tool',
      parameters: { type: 'object' },
      timeoutMs: 30,
      execute: async () => {
        await new Promise((r) => setTimeout(r, 250));
        return { success: true, summary: 'late', output: 'late' };
      },
    });

    const denied = await registry.execute(
      { id: 'c3', type: 'function', function: { name: 'restricted', arguments: '{}' } },
      createBaseCtx(),
    );
    expect(denied.success).toBe(false);
    expect(denied.summary).toContain('Admin required');

    const truncated = await registry.execute(
      { id: 'c4', type: 'function', function: { name: 'big', arguments: '{}' } },
      createBaseCtx(),
    );
    expect(truncated.success).toBe(true);
    expect(truncated.output).toContain('[truncated]');

    const timedOut = await registry.execute(
      { id: 'c5', type: 'function', function: { name: 'slow', arguments: '{}' } },
      createBaseCtx(),
    );
    expect(timedOut.success).toBe(false);
    expect(timedOut.output).toContain('timed out');

    const aborted = new AbortController();
    aborted.abort();
    const cancelled = await registry.execute(
      { id: 'c6', type: 'function', function: { name: 'big', arguments: '{}' } },
      createBaseCtx(aborted.signal),
    );
    expect(cancelled.success).toBe(false);
    expect(cancelled.output).toContain('Cancelled');
  });
});
