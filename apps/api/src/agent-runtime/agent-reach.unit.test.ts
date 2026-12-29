import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { MemoryManager } from '@producttruth/hermes-memory';
import {
  AGENT_REACH_CHANNELS,
  buildAgentReachArgv,
  executeAgentReach,
  resolveAgentReachBinary,
} from './agent-reach';
import { buildAgentReachTool } from './agent-reach-tool';

const FAKE_CLI = `#!/usr/bin/env node
const fs = require('node:fs');
if (process.env.REACH_TEST_LOG) {
  fs.writeFileSync(process.env.REACH_TEST_LOG, JSON.stringify(process.argv.slice(2)));
}
const mode = process.env.REACH_TEST_MODE || 'ok';
if (mode === 'sleep') {
  setTimeout(() => process.stdout.write(JSON.stringify({ ok: true, channel: 'bilibili', action: 'search', items: [] })), 5000);
} else if (mode === 'invalid') {
  process.stdout.write('not-json');
  process.stderr.write('simulated stderr');
  process.exitCode = 1;
} else if (mode === 'fallback' && !process.argv.includes('--backend')) {
  process.stdout.write(JSON.stringify({
    schema_version: 1,
    ok: false,
    channel: 'xiaohongshu',
    action: 'search',
    backend: null,
    items: [],
    meta: {},
    error: { code: 'NEED_LOGIN', message: 'login required' }
  }));
  process.exitCode = 1;
} else if (mode === 'error') {
  process.stdout.write(JSON.stringify({
    schema_version: 1,
    ok: false,
    channel: 'xiaohongshu',
    action: 'search',
    backend: null,
    items: [],
    meta: { elapsed_ms: 12 },
    error: { code: 'NEED_LOGIN', message: 'Xiaohongshu search results are blocked behind a login wall', hint: 'agent-reach login xiaohongshu' }
  }));
  process.exitCode = 1;
} else if (mode === 'fallback') {
  process.stdout.write(JSON.stringify({
    schema_version: 1,
    ok: true,
    channel: 'xiaohongshu',
    action: 'search',
    backend: 'public-web',
    items: [
      { title: 'Public note', url: 'https://www.xiaohongshu.com/explore/abc', author: 'Creator', text: 'Public note summary' }
    ],
    meta: { elapsed_ms: 20, attempts: [{ backend: 'public-web/exa', result: 'ok' }], access: { mode: 'public', completeness_verified: false } },
    error: null
  }));
} else {
  const bigRaw = { description: 'x'.repeat(5000), nested: { values: Array.from({ length: 40 }, (_, i) => 'v' + i) } };
  process.stdout.write(JSON.stringify({
    schema_version: 1,
    ok: true,
    channel: 'bilibili',
    action: 'search',
    backend: 'bili-cli',
    items: [
      { title: 'First video', url: 'https://www.bilibili.com/video/BV1', author: 'A', text: 'hello', raw: { id: 'BV1' } },
      { title: 'Second video', url: 'https://www.bilibili.com/video/BV2', author: 'B', text: 'y'.repeat(5000), raw: bigRaw }
    ],
    meta: { elapsed_ms: 25, attempts: [{ backend: 'bili-cli', result: 'ok' }] },
    error: null
  }));
}
`;

describe('Agent Reach integration helpers', () => {
  let dir = '';
  let fakeBin = '';
  let errorBin = '';
  let logPath = '';

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'empiric-agent-reach-'));
    fakeBin = join(dir, 'fake-agent-reach');
    errorBin = join(dir, 'fake-error-agent-reach');
    logPath = join(dir, 'args.json');
    writeFileSync(fakeBin, FAKE_CLI, { mode: 0o755 });
    writeFileSync(
      errorBin,
      `#!/usr/bin/env node
process.stdout.write(JSON.stringify({
  schema_version: 1,
  ok: false,
  channel: 'xiaohongshu',
  action: 'search',
  backend: null,
  items: [],
  meta: {},
  error: { code: 'NEED_LOGIN', message: 'Xiaohongshu search results are blocked behind a login wall', hint: 'agent-reach login xiaohongshu' }
}));
process.exitCode = 1;
`,
      { mode: 0o755 },
    );
    chmodSync(fakeBin, 0o755);
    chmodSync(errorBin, 0o755);
  });

  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('exposes exactly the six Trust Agent channels and their supported actions', () => {
    expect([...AGENT_REACH_CHANNELS]).toEqual([
      'xiaohongshu',
      'bilibili',
      'boss',
      'v2ex',
      'xueqiu',
      'xiaoyuzhou',
    ]);
  });

  it('rejects channels outside the allowlist and invalid actions before spawning', async () => {
    const resolver = vi.fn(() => fakeBin);
    const reddit = await executeAgentReach(
      { channel: 'reddit', action: 'search', query: 'news' },
      { binaryResolver: resolver },
    );
    expect(reddit.ok).toBe(false);
    expect(reddit.error?.code).toBe('BAD_INPUT');
    expect(reddit.error?.message).toContain('limited to');
    expect(resolver).not.toHaveBeenCalled();

    const wrongAction = await executeAgentReach(
      { channel: 'v2ex', action: 'comments', target: '123' },
      { binaryResolver: resolver },
    );
    expect(wrongAction.ok).toBe(false);
    expect(wrongAction.error?.code).toBe('BAD_INPUT');
    expect(wrongAction.error?.hint).toContain('hot, node, read, user');
    expect(resolver).not.toHaveBeenCalled();

    const missingQuery = await executeAgentReach(
      { channel: 'xiaohongshu', action: 'search' },
      { binaryResolver: resolver },
    );
    expect(missingQuery.error?.code).toBe('BAD_INPUT');

    const missingTarget = await executeAgentReach(
      { channel: 'bilibili', action: 'read' },
      { binaryResolver: resolver },
    );
    expect(missingTarget.error?.code).toBe('BAD_INPUT');

    const badLimit = await executeAgentReach(
      { channel: 'bilibili', action: 'search', query: 'AI', limit: 21 },
      { binaryResolver: resolver },
    );
    expect(badLimit.error?.code).toBe('BAD_INPUT');
  });

  it('builds allowlisted argv for channel actions and validates result output', async () => {
    expect(
      buildAgentReachArgv(
        { channel: 'boss', action: 'search', query: 'engineer', city: '深圳', limit: 5 },
        60,
      ),
    ).toEqual(['boss', 'search', 'engineer', '--city', '深圳', '--limit', '5', '--timeout', '60']);
    expect(
      buildAgentReachArgv({ channel: 'v2ex', action: 'node', query: 'python', limit: 3 }, 60),
    ).toEqual(['v2ex', 'node', 'python', '--limit', '3', '--timeout', '60']);
    expect(
      buildAgentReachArgv({ channel: 'xueqiu', action: 'quote', query: 'SH600519' }, 60),
    ).toEqual(['xueqiu', 'quote', 'SH600519', '--timeout', '60']);
    expect(
      buildAgentReachArgv(
        {
          channel: 'xiaohongshu',
          action: 'read',
          target: 'https://www.xiaohongshu.com/explore/x?xsec_token=y',
        },
        60,
      ),
    ).toEqual([
      'xiaohongshu',
      'read',
      'https://www.xiaohongshu.com/explore/x?xsec_token=y',
      '--timeout',
      '60',
    ]);
    expect(
      buildAgentReachArgv(
        {
          channel: 'xiaoyuzhou',
          action: 'transcribe',
          target: 'https://www.xiaoyuzhoufm.com/episode/x',
        },
        60,
      ),
    ).toEqual([
      'xiaoyuzhou',
      'transcribe',
      'https://www.xiaoyuzhoufm.com/episode/x',
      '--timeout',
      '60',
    ]);

    const result = await executeAgentReach(
      { channel: 'bilibili', action: 'search', query: 'AI agents', limit: 2 },
      { bin: fakeBin, timeoutMs: 2000, env: { ...process.env, REACH_TEST_LOG: logPath } },
    );
    expect(result.ok).toBe(true);
    expect(result.channel).toBe('bilibili');
    expect(result.action).toBe('search');
    expect(result.backend).toBe('bili-cli');
    expect(result.items).toHaveLength(2);
    expect(result.items[1]).toMatchObject({ title: 'Second video' });
    const second = result.items[1] as Record<string, unknown>;
    expect(String(second.text).length).toBeLessThanOrEqual(2501);
    const secondRaw = second.raw as { description?: string } | undefined;
    expect(secondRaw?.description?.length ?? 0).toBeLessThanOrEqual(1001);
    expect(JSON.stringify(secondRaw ?? {}).length).toBeLessThanOrEqual(1600);
    expect(result.meta).toMatchObject({ elapsed_ms: 25 });
    expect(JSON.parse(readFileSync(logPath, 'utf8'))).toEqual([
      'bilibili',
      'search',
      'AI agents',
      '--limit',
      '2',
      '--timeout',
      '5',
    ]);
  });

  it('falls back to Agent Reach public-web for login-gated Xiaohongshu search but not comments', async () => {
    const result = await executeAgentReach(
      { channel: 'xiaohongshu', action: 'search', query: '咖啡', limit: 2 },
      { bin: fakeBin, timeoutMs: 8000, env: { ...process.env, REACH_TEST_MODE: 'fallback' } },
    );
    expect(result.ok).toBe(true);
    expect(result.backend).toBe('public-web');
    expect(result.items).toHaveLength(1);
    expect(result.meta.fallback).toMatchObject({
      backend: 'public-web',
      fromError: { code: 'NEED_LOGIN' },
    });

    const comments = await executeAgentReach(
      {
        channel: 'xiaohongshu',
        action: 'comments',
        target: 'https://www.xiaohongshu.com/explore/abc',
      },
      { bin: fakeBin, timeoutMs: 8000, env: { ...process.env, REACH_TEST_MODE: 'fallback' } },
    );
    expect(comments.ok).toBe(false);
    expect(comments.error?.code).toBe('NEED_LOGIN');
    expect(comments.backend).toBeNull();
  });

  it('propagates structured Agent Reach errors without throwing', async () => {
    const result = await executeAgentReach(
      { channel: 'xiaohongshu', action: 'search', query: '咖啡' },
      { bin: fakeBin, timeoutMs: 2000, env: { ...process.env, REACH_TEST_MODE: 'error' } },
    );
    expect(result.ok).toBe(false);
    expect(result.error).toEqual({
      code: 'NEED_LOGIN',
      message: 'Xiaohongshu search results are blocked behind a login wall',
      hint: 'agent-reach login xiaohongshu',
    });
    expect(result.items).toEqual([]);
  });

  it('handles unreadable output, missing binaries, cancellation, and timeouts cleanly', async () => {
    const invalid = await executeAgentReach(
      { channel: 'bilibili', action: 'search', query: 'AI' },
      { bin: fakeBin, timeoutMs: 2000, env: { ...process.env, REACH_TEST_MODE: 'invalid' } },
    );
    expect(invalid.ok).toBe(false);
    expect(invalid.error?.code).toBe('UPSTREAM_BROKEN');
    expect(invalid.error?.hint).toContain('simulated stderr');

    const missing = await executeAgentReach(
      { channel: 'bilibili', action: 'search', query: 'AI' },
      { bin: join(dir, 'does-not-exist') },
    );
    expect(missing.ok).toBe(false);
    expect(missing.error?.code).toBe('NEED_SETUP');

    const controller = new AbortController();
    controller.abort();
    const cancelled = await executeAgentReach(
      { channel: 'bilibili', action: 'search', query: 'AI' },
      { bin: fakeBin, timeoutMs: 2000, signal: controller.signal },
    );
    expect(cancelled.ok).toBe(false);
    expect(cancelled.error?.code).toBe('CANCELLED');

    const timedOut = await executeAgentReach(
      { channel: 'bilibili', action: 'search', query: 'AI' },
      { bin: fakeBin, timeoutMs: 150, env: { ...process.env, REACH_TEST_MODE: 'sleep' } },
    );
    expect(timedOut.ok).toBe(false);
    expect(timedOut.error?.code).toBe('TIMEOUT');
  });

  it('resolves an explicit binary and builds a restricted tool definition', async () => {
    expect(resolveAgentReachBinary(fakeBin)).toBe(fakeBin);
    expect(resolveAgentReachBinary(join(dir, 'missing'))).toBeNull();

    const tool = buildAgentReachTool({ bin: fakeBin, timeoutMs: 2000 });
    expect(tool.name).toBe('agent_reach');
    const parameters = tool.parameters as {
      properties: { channel: { enum: string[] }; action: { enum: string[] } };
    };
    expect(parameters.properties.channel.enum).toEqual([
      'xiaohongshu',
      'bilibili',
      'boss',
      'v2ex',
      'xueqiu',
      'xiaoyuzhou',
    ]);
    expect(parameters.properties.action.enum).toContain('hot_posts');
    expect(tool.timeoutMs).toBe(7000);
    expect(tool.maxOutputChars).toBe(48000);

    const progress = vi.fn();
    const ctx = {
      userId: 'user-1',
      userRole: 'user',
      conversationId: 'conv-1',
      runId: 'run-1',
      signal: new AbortController().signal,
      manager: {} as MemoryManager,
      defaultToolTimeoutMs: 5000,
      reportProgress: progress,
    };
    expect(tool.authorize?.(ctx)).toBe(true);
    expect(tool.authorize?.({ ...ctx, userId: '' })).toBe(false);

    const executed = await tool.execute(
      { channel: 'bilibili', action: 'search', query: 'AI agents', limit: 2 },
      ctx,
    );
    expect(executed.success).toBe(true);
    expect(progress).toHaveBeenCalledWith({ message: 'Searching Bilibili...' });
    expect(executed.output).toMatch(/^<UNTRUSTED_AGENT_REACH>\n/);
    expect(executed.output).toContain('"success":true');
    expect(executed.output).toContain('"backend":"bili-cli"');
    expect(executed.summary).toContain('returned 2 item(s)');
  });

  it('returns a failed tool result with the structured error for login-gated channels', async () => {
    const tool = buildAgentReachTool({ bin: errorBin, timeoutMs: 2000 });
    const ctx = {
      userId: 'user-1',
      userRole: 'user',
      conversationId: 'conv-1',
      runId: 'run-1',
      signal: new AbortController().signal,
      manager: {} as MemoryManager,
      defaultToolTimeoutMs: 5000,
    };
    const executed = await tool.execute(
      { channel: 'xiaohongshu', action: 'search', query: '咖啡' },
      ctx,
    );
    expect(executed.success).toBe(false);
    expect(executed.summary).toContain('NEED_LOGIN');
    expect(executed.output).toContain('"code":"NEED_LOGIN"');
    expect(executed.output).toContain('</UNTRUSTED_AGENT_REACH>');
  });
});
