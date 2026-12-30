import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { MemoryManager } from '@producttruth/hermes-memory';
import {
  AGENT_REACH_BLOCKED_CHANNELS,
  AGENT_REACH_CHANNEL_ACTIONS,
  AGENT_REACH_CHANNELS,
  buildAgentReachArgv,
  executeAgentReach,
  resolveAgentReachBinary,
} from './agent-reach';
import { buildAgentReachTool } from './agent-reach-tool';

const FAKE_CLI = `#!/usr/bin/env node
const fs = require('node:fs');
if (process.env.REACH_TEST_LOG) {
  fs.appendFileSync(process.env.REACH_TEST_LOG, JSON.stringify(process.argv.slice(2)) + '\\n');
}
const channel = process.argv[2];
const action = process.argv[3];
const mode = process.env.REACH_TEST_MODE || 'ok';
if (mode === 'sleep') {
  setTimeout(() => process.stdout.write(JSON.stringify({ ok: true, channel, action, items: [] })), 5000);
} else if (mode === 'invalid') {
  process.stdout.write('not-json');
  process.stderr.write('simulated stderr');
  process.exitCode = 1;
} else if (mode === 'fallback' && channel === 'linkedin' && action === 'jobs' && !process.argv.includes('--backend')) {
  process.stdout.write(JSON.stringify({
    schema_version: 1, ok: false, channel, action, backend: null, items: [], meta: {},
    error: { code: 'NEED_LOGIN', message: 'login required' }
  }));
  process.exitCode = 1;
} else if (mode === 'fallback' && channel === 'linkedin' && action === 'jobs') {
  process.stdout.write(JSON.stringify({
    schema_version: 1, ok: true, channel, action, backend: 'public-web',
    items: [
      { title: 'Public job', url: 'https://www.linkedin.com/jobs/view/123', author: 'Co', text: 'Job summary' }
    ],
    meta: { elapsed_ms: 20, attempts: [{ backend: 'public-web/exa', result: 'ok' }], access: { mode: 'public', completeness_verified: false } },
    error: null
  }));
} else if (mode === 'fallback') {
  process.stdout.write(JSON.stringify({
    schema_version: 1, ok: false, channel, action, backend: null, items: [], meta: {},
    error: { code: 'NEED_LOGIN', message: 'login required' }
  }));
  process.exitCode = 1;
} else if (mode === 'error') {
  process.stdout.write(JSON.stringify({
    schema_version: 1, ok: false, channel, action, backend: null, items: [], meta: { elapsed_ms: 12 },
    error: { code: 'NEED_LOGIN', message: 'Instagram search requires login', hint: 'Ask the user to log in to instagram.com.' }
  }));
  process.exitCode = 1;
} else {
  const bigRaw = { description: 'x'.repeat(5000), nested: { values: Array.from({ length: 40 }, (_, i) => 'v' + i) } };
  process.stdout.write(JSON.stringify({
    schema_version: 1, ok: true, channel, action, backend: channel === 'youtube' ? 'yt-dlp' : 'test-backend',
    items: [
      { title: 'First result', url: 'https://example.com/1', author: 'A', text: 'hello', raw: { id: '1' } },
      { title: 'Second result', url: 'https://example.com/2', author: 'B', text: 'y'.repeat(5000), raw: bigRaw }
    ],
    meta: { elapsed_ms: 25, attempts: [{ backend: 'test', result: 'ok' }] },
    error: null
  }));
}
`;

function readInvocations(path: string): string[][] {
  try {
    return readFileSync(path, 'utf8')
      .trim()
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line) as string[]);
  } catch {
    return [];
  }
}

describe('Agent Reach integration helpers', () => {
  let dir = '';
  let fakeBin = '';
  let errorBin = '';
  let logPath = '';

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'empiric-agent-reach-'));
    fakeBin = join(dir, 'fake-agent-reach');
    errorBin = join(dir, 'fake-error-agent-reach');
    logPath = join(dir, 'args.jsonl');
    writeFileSync(fakeBin, FAKE_CLI, { mode: 0o755 });
    writeFileSync(
      errorBin,
      `#!/usr/bin/env node
const channel = process.argv[2];
const action = process.argv[3];
process.stdout.write(JSON.stringify({
  schema_version: 1, ok: false, channel, action, backend: null, items: [], meta: {},
  error: { code: 'NEED_LOGIN', message: 'Instagram search requires login', hint: 'Ask the user to log in to instagram.com.' }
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

  it('exposes exactly the eight allowed channels and blocks the six excluded channels', () => {
    expect([...AGENT_REACH_CHANNELS]).toEqual([
      'github',
      'youtube',
      'web',
      'reddit',
      'linkedin',
      'twitter',
      'facebook',
      'instagram',
    ]);
    expect([...AGENT_REACH_BLOCKED_CHANNELS]).toEqual([
      'xiaohongshu',
      'bilibili',
      'boss',
      'v2ex',
      'xueqiu',
      'xiaoyuzhou',
    ]);
    expect(AGENT_REACH_CHANNEL_ACTIONS).toMatchObject({
      github: ['search', 'read'],
      youtube: ['read', 'search', 'subtitle', 'transcribe'],
      web: ['search', 'read'],
      reddit: ['search', 'read', 'subreddit'],
      linkedin: ['jobs', 'read'],
      twitter: ['search', 'profile', 'tweets', 'thread'],
      facebook: ['search', 'profile'],
      instagram: ['search', 'profile', 'posts'],
    });
  });

  it('rejects excluded channels before spawning the CLI', async () => {
    const resolver = vi.fn(() => fakeBin);
    for (const channel of AGENT_REACH_BLOCKED_CHANNELS) {
      const result = await executeAgentReach(
        { channel, action: 'search', query: 'test' },
        { binaryResolver: resolver },
      );
      expect(result.ok).toBe(false);
      expect(result.error?.code).toBe('BAD_INPUT');
      expect(result.error?.message).toContain('disabled for Trust Agent');
      expect(result.error?.message).toContain('limited to');
      expect(result.error?.hint).toContain('github');
    }
    const unknown = await executeAgentReach(
      { channel: 'tiktok', action: 'search', query: 'test' },
      { binaryResolver: resolver },
    );
    expect(unknown.ok).toBe(false);
    expect(unknown.error?.code).toBe('BAD_INPUT');
    expect(unknown.error?.message).toBe('That public source is not available in this workspace.');
    expect(resolver).not.toHaveBeenCalled();
  });

  it('rejects invalid actions, missing fields, unsupported flags, and bad limits before spawning', async () => {
    const resolver = vi.fn(() => fakeBin);
    const wrongAction = await executeAgentReach(
      { channel: 'github', action: 'comments', target: '123' },
      { binaryResolver: resolver },
    );
    expect(wrongAction.ok).toBe(false);
    expect(wrongAction.error?.code).toBe('BAD_INPUT');
    expect(wrongAction.error?.hint).toContain('search, read');

    const missingQuery = await executeAgentReach(
      { channel: 'linkedin', action: 'jobs' },
      { binaryResolver: resolver },
    );
    expect(missingQuery.error?.code).toBe('BAD_INPUT');
    expect(missingQuery.error?.hint).toContain('job keywords');

    const missingSubreddit = await executeAgentReach(
      { channel: 'reddit', action: 'subreddit' },
      { binaryResolver: resolver },
    );
    expect(missingSubreddit.error?.code).toBe('BAD_INPUT');
    expect(missingSubreddit.error?.hint).toContain('subreddit name');

    const missingTarget = await executeAgentReach(
      { channel: 'youtube', action: 'subtitle' },
      { binaryResolver: resolver },
    );
    expect(missingTarget.error?.code).toBe('BAD_INPUT');

    const badLocation = await executeAgentReach(
      { channel: 'github', action: 'search', query: 'agent', location: 'Remote' },
      { binaryResolver: resolver },
    );
    expect(badLocation.error?.code).toBe('BAD_INPUT');
    expect(badLocation.error?.message).toContain('location is not supported');

    const badLang = await executeAgentReach(
      { channel: 'github', action: 'search', query: 'agent', lang: 'en' },
      { binaryResolver: resolver },
    );
    expect(badLang.error?.code).toBe('BAD_INPUT');
    expect(badLang.error?.message).toContain('lang is not supported');

    const badLimit = await executeAgentReach(
      { channel: 'github', action: 'search', query: 'AI', limit: 21 },
      { binaryResolver: resolver },
    );
    expect(badLimit.error?.code).toBe('BAD_INPUT');
    expect(resolver).not.toHaveBeenCalled();
  });

  it('builds allowlisted argv for allowed channel actions and validates result output', async () => {
    expect(
      buildAgentReachArgv(
        { channel: 'linkedin', action: 'jobs', query: 'engineer', location: 'Remote', limit: 5 },
        60,
      ),
    ).toEqual([
      'linkedin',
      'jobs',
      'engineer',
      '--location',
      'Remote',
      '--limit',
      '5',
      '--timeout',
      '60',
    ]);
    expect(
      buildAgentReachArgv(
        {
          channel: 'youtube',
          action: 'subtitle',
          target: 'https://www.youtube.com/watch?v=x',
          lang: 'en',
        },
        60,
      ),
    ).toEqual([
      'youtube',
      'subtitle',
      'https://www.youtube.com/watch?v=x',
      '--lang',
      'en',
      '--timeout',
      '60',
    ]);
    expect(
      buildAgentReachArgv(
        { channel: 'reddit', action: 'subreddit', query: 'python', limit: 3 },
        60,
      ),
    ).toEqual(['reddit', 'subreddit', 'python', '--limit', '3', '--timeout', '60']);
    expect(
      buildAgentReachArgv({ channel: 'twitter', action: 'tweets', query: 'OpenAI', limit: 2 }, 60),
    ).toEqual(['twitter', 'tweets', 'OpenAI', '--limit', '2', '--timeout', '60']);
    expect(
      buildAgentReachArgv({ channel: 'facebook', action: 'profile', query: 'zuck' }, 60),
    ).toEqual(['facebook', 'profile', 'zuck', '--timeout', '60']);
    expect(
      buildAgentReachArgv({ channel: 'instagram', action: 'posts', query: 'nasa', limit: 2 }, 60),
    ).toEqual(['instagram', 'posts', 'nasa', '--limit', '2', '--timeout', '60']);
    expect(
      buildAgentReachArgv(
        { channel: 'github', action: 'read', target: 'Panniantong/Agent-Reach', limit: 5 },
        60,
      ),
    ).toEqual(['github', 'read', 'Panniantong/Agent-Reach', '--timeout', '60']);
    expect(
      buildAgentReachArgv({ channel: 'web', action: 'search', query: 'agent reach', limit: 2 }, 60),
    ).toEqual(['web', 'search', 'agent reach', '--limit', '2', '--timeout', '60']);
    expect(
      buildAgentReachArgv({ channel: 'twitter', action: 'thread', target: '12345' }, 60),
    ).toEqual(['twitter', 'thread', '12345', '--timeout', '60']);

    rmSync(logPath, { force: true });
    const result = await executeAgentReach(
      { channel: 'youtube', action: 'search', query: 'AI agents', limit: 2 },
      { bin: fakeBin, timeoutMs: 2000, env: { ...process.env, REACH_TEST_LOG: logPath } },
    );
    expect(result.ok).toBe(true);
    expect(result.channel).toBe('youtube');
    expect(result.action).toBe('search');
    expect(result.backend).toBe('yt-dlp');
    expect(result.items).toHaveLength(2);
    expect(result.items[1]).toMatchObject({ title: 'Second result' });
    const second = result.items[1] as Record<string, unknown>;
    expect(String(second.text).length).toBeLessThanOrEqual(2501);
    const secondRaw = second.raw as { description?: string } | undefined;
    expect(secondRaw?.description?.length ?? 0).toBeLessThanOrEqual(1001);
    expect(JSON.stringify(secondRaw ?? {}).length).toBeLessThanOrEqual(1600);
    expect(result.meta).toMatchObject({ elapsed_ms: 25 });
    expect(readInvocations(logPath)).toEqual([
      ['youtube', 'search', 'AI agents', '--limit', '2', '--timeout', '5'],
    ]);
  });

  it('falls back to Agent Reach public-web for login-gated LinkedIn jobs but not for actions without a route', async () => {
    rmSync(logPath, { force: true });
    const result = await executeAgentReach(
      { channel: 'linkedin', action: 'jobs', query: 'python developer', limit: 2 },
      {
        bin: fakeBin,
        timeoutMs: 8000,
        env: { ...process.env, REACH_TEST_MODE: 'fallback', REACH_TEST_LOG: logPath },
      },
    );
    expect(result.ok).toBe(true);
    expect(result.backend).toBe('public-web');
    expect(result.items).toHaveLength(1);
    expect(result.meta.fallback).toMatchObject({
      backend: 'public-web',
      fromError: { code: 'NEED_LOGIN' },
    });
    const invocations = readInvocations(logPath);
    expect(invocations).toHaveLength(2);
    expect(invocations[0]).not.toContain('--backend');
    expect(invocations[1]?.slice(0, 7)).toEqual([
      'linkedin',
      'jobs',
      'python developer',
      '--limit',
      '2',
      '--backend',
      'public-web',
    ]);
    expect(invocations[1]?.[7]).toBe('--timeout');

    rmSync(logPath, { force: true });
    const unsupported = await executeAgentReach(
      { channel: 'youtube', action: 'search', query: 'AI agents' },
      {
        bin: fakeBin,
        timeoutMs: 8000,
        env: { ...process.env, REACH_TEST_MODE: 'fallback', REACH_TEST_LOG: logPath },
      },
    );
    expect(unsupported.ok).toBe(false);
    expect(unsupported.error?.code).toBe('NEED_LOGIN');
    expect(unsupported.backend).toBeNull();
    expect(readInvocations(logPath)).toHaveLength(1);
  });

  it('propagates structured Agent Reach errors without throwing', async () => {
    const result = await executeAgentReach(
      { channel: 'instagram', action: 'search', query: 'nasa' },
      { bin: fakeBin, timeoutMs: 2000, env: { ...process.env, REACH_TEST_MODE: 'error' } },
    );
    expect(result.ok).toBe(false);
    expect(result.error).toEqual({
      code: 'NEED_LOGIN',
      message: 'Instagram search requires login',
      hint: 'Ask the user to log in to instagram.com.',
    });
    expect(result.items).toEqual([]);
  });

  it('handles unreadable output, missing binaries, cancellation, and timeouts cleanly', async () => {
    const invalid = await executeAgentReach(
      { channel: 'github', action: 'search', query: 'AI' },
      { bin: fakeBin, timeoutMs: 2000, env: { ...process.env, REACH_TEST_MODE: 'invalid' } },
    );
    expect(invalid.ok).toBe(false);
    expect(invalid.error?.code).toBe('UPSTREAM_BROKEN');
    expect(invalid.error?.hint).toContain('simulated stderr');

    const missing = await executeAgentReach(
      { channel: 'github', action: 'search', query: 'AI' },
      { bin: join(dir, 'does-not-exist') },
    );
    expect(missing.ok).toBe(false);
    expect(missing.error?.code).toBe('NEED_SETUP');

    const controller = new AbortController();
    controller.abort();
    const cancelled = await executeAgentReach(
      { channel: 'github', action: 'search', query: 'AI' },
      { bin: fakeBin, timeoutMs: 2000, signal: controller.signal },
    );
    expect(cancelled.ok).toBe(false);
    expect(cancelled.error?.code).toBe('CANCELLED');

    const timedOut = await executeAgentReach(
      { channel: 'github', action: 'search', query: 'AI' },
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
    expect(tool.description).toContain('GitHub, YouTube, Web, Reddit, LinkedIn');
    expect(tool.description).not.toContain('Xiaohongshu');
    expect(tool.description).not.toContain('Bilibili');
    expect(tool.description).not.toContain('Xueqiu');
    const parameters = tool.parameters as {
      properties: { channel: { enum: string[] }; action: { enum: string[] } };
    };
    expect(parameters.properties.channel.enum).toEqual([
      'github',
      'youtube',
      'web',
      'reddit',
      'linkedin',
      'twitter',
      'facebook',
      'instagram',
    ]);
    expect(parameters.properties.action.enum).toEqual(
      expect.arrayContaining(['jobs', 'subreddit', 'profile', 'tweets', 'thread', 'posts']),
    );
    expect(parameters.properties.action.enum).not.toContain('comments');
    expect(parameters.properties.action.enum).not.toContain('hot');
    expect(parameters.properties.action.enum).not.toContain('quote');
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
      { channel: 'youtube', action: 'search', query: 'AI agents', limit: 2 },
      ctx,
    );
    expect(executed.success).toBe(true);
    expect(progress).toHaveBeenCalledWith({ message: 'Searching YouTube...' });
    expect(executed.output).toMatch(/^<UNTRUSTED_AGENT_REACH>\n/);
    expect(executed.output).toContain('"success":true');
    expect(executed.output).toContain('"backend":"yt-dlp"');
    expect(executed.summary).toContain('returned 2 item(s)');

    const blocked = await tool.execute(
      { channel: 'xiaohongshu', action: 'search', query: '咖啡' },
      ctx,
    );
    expect(blocked.success).toBe(false);
    expect(blocked.summary).toContain('BAD_INPUT');
    expect(blocked.output).toContain('disabled for Trust Agent');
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
      { channel: 'instagram', action: 'search', query: 'nasa' },
      ctx,
    );
    expect(executed.success).toBe(false);
    expect(executed.summary).toContain('NEED_LOGIN');
    expect(executed.output).toContain('"code":"NEED_LOGIN"');
    expect(executed.output).toContain('</UNTRUSTED_AGENT_REACH>');
  });
});
