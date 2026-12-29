import 'reflect-metadata';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentTurnRequest, AIProvider } from '@producttruth/ai-contracts';
import { AppModule } from './app.module';
import { AuthService } from './auth/auth.service';
import { DataStoreService } from './common/data-store.service';
import { PipelineRunnerService } from './jobs/pipeline-runner.service';

const FAKE_REACH_CLI = `#!/usr/bin/env node
const args = process.argv.slice(2);
if (process.env.REACH_TEST_MODE === 'error') {
  process.stdout.write(JSON.stringify({
    schema_version: 1,
    ok: false,
    channel: args[0],
    action: args[1],
    backend: null,
    items: [],
    meta: {},
    error: { code: 'NEED_LOGIN', message: 'Instagram search requires login', hint: 'Ask the user to log in to instagram.com.' }
  }));
  process.exitCode = 1;
} else {
  process.stdout.write(JSON.stringify({
    schema_version: 1,
    ok: true,
    channel: args[0],
    action: args[1],
    backend: args[0] === 'youtube' ? 'yt-dlp' : 'test-backend',
    items: [
      { title: 'First AI video', url: 'https://www.youtube.com/watch?v=abc123', author: 'Creator', text: 'Video description' }
    ],
    meta: { elapsed_ms: 10, attempts: [{ backend: 'yt-dlp', result: 'ok' }] },
    error: null
  }));
}
`;

describe('Trust Agent Agent Reach integration', () => {
  let app: INestApplication;
  let store: DataStoreService;
  let authService: AuthService;
  let tempDir = '';
  let fakeBin = '';
  let generateAgentTurn: ReturnType<typeof vi.fn>;
  const previousEnv: Record<string, string | undefined> = {};

  beforeAll(async () => {
    for (const key of [
      'AGENT_REACH_ENABLED',
      'AGENT_REACH_BIN',
      'AGENT_REACH_TIMEOUT_MS',
      'REACH_TEST_MODE',
    ]) {
      previousEnv[key] = process.env[key];
    }
    tempDir = mkdtempSync(join(tmpdir(), 'empiric-reach-int-'));
    fakeBin = join(tempDir, 'fake-agent-reach');
    writeFileSync(fakeBin, FAKE_REACH_CLI, { mode: 0o755 });
    chmodSync(fakeBin, 0o755);

    process.env.NODE_ENV = 'test';
    process.env.PERSISTENCE_MODE = 'local-memory';
    process.env.QUEUE_MODE = 'in-memory';
    process.env.SCRAPING_PROVIDER = 'fixture';
    process.env.STAGEHAND_ENABLED = 'false';
    process.env.AI_PROVIDER = 'mock';
    process.env.AGENT_ENABLED = 'true';
    process.env.AGENT_REACH_ENABLED = 'true';
    process.env.AGENT_REACH_BIN = fakeBin;
    process.env.AGENT_REACH_TIMEOUT_MS = '10000';
    process.env.DATABASE_URL = '';
    delete process.env.REACH_TEST_MODE;

    generateAgentTurn = vi.fn(async (request: AgentTurnRequest) => {
      const toolMessage = request.messages.find(
        (message) => message.role === 'tool' && message.name === 'agent_reach',
      );
      if (!toolMessage) {
        const tool = request.tools.find((item) => item.function.name === 'agent_reach');
        expect(tool).toBeTruthy();
        expect(
          (tool?.function.parameters as { properties: { channel: { enum: string[] } } }).properties
            .channel.enum,
        ).toEqual([
          'github',
          'youtube',
          'web',
          'reddit',
          'linkedin',
          'twitter',
          'facebook',
          'instagram',
        ]);
        return {
          providerId: 'fake-reach-provider',
          model: 'fake',
          content: null,
          toolCalls: [
            {
              id: 'call-reach-1',
              type: 'function' as const,
              function: {
                name: 'agent_reach',
                arguments: JSON.stringify({
                  channel: 'youtube',
                  action: 'search',
                  query: 'AI agents',
                  limit: 2,
                }),
              },
            },
          ],
          durationMs: 1,
          tokenUsage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
          estimatedCostUsd: 0,
        };
      }
      expect(toolMessage.content).toContain('<UNTRUSTED_AGENT_REACH>');
      expect(toolMessage.content).toContain('First AI video');
      expect(toolMessage.content).toContain('yt-dlp');
      return {
        providerId: 'fake-reach-provider',
        model: 'fake',
        content: JSON.stringify({
          answer: 'YouTube search returned one result: **First AI video**.',
          insufficientEvidence: false,
          citedReviewIds: [],
          keyTakeaways: ['First AI video'],
        }),
        toolCalls: [],
        durationMs: 1,
        tokenUsage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
        estimatedCostUsd: 0,
      };
    });

    const fakeProvider = {
      providerId: 'fake-reach-provider',
      generateAgentTurn,
      generateStructured: vi.fn(),
      healthCheck: vi.fn(),
    } as unknown as AIProvider;

    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(PipelineRunnerService)
      .useValue({
        resolveAIProvider: () => fakeProvider,
        onModuleDestroy: async () => undefined,
      })
      .compile();
    app = moduleRef.createNestApplication();
    app.setGlobalPrefix('api/v1');
    await app.init();
    store = app.get(DataStoreService);
    authService = app.get(AuthService);
  });

  beforeEach(() => {
    store.resetForTests();
    generateAgentTurn.mockClear();
    delete process.env.REACH_TEST_MODE;
  });

  afterAll(async () => {
    await app?.close();
    if (tempDir) rmSync(tempDir, { recursive: true, force: true });
    for (const [key, value] of Object.entries(previousEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  it('registers agent_reach, executes a real tool call through the agent loop, and returns the grounded answer', async () => {
    const user = authService.localSignUp({
      email: 'agent-reach-int@example.com',
      password: 'Password123!',
    });
    const response = await request(app.getHttpServer())
      .post('/api/v1/assistant/ask')
      .set('Authorization', `Bearer ${user.accessToken}`)
      .send({ question: 'Search YouTube for AI agents' })
      .expect(201);

    expect(response.body.message.content).toContain('First AI video');
    expect(response.body.toolEvents).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: 'agent_reach',
          success: true,
          summary: expect.stringContaining('returned 1 item(s)'),
        }),
      ]),
    );
    expect(response.body.message.model_metadata?.trace).toEqual(
      expect.arrayContaining([expect.stringContaining('agent_reach:')]),
    );
    expect(generateAgentTurn).toHaveBeenCalledTimes(2);
  });

  it('passes a login-gated platform error back to the agent as structured data without failing the run', async () => {
    process.env.REACH_TEST_MODE = 'error';
    generateAgentTurn.mockImplementation(async (request: AgentTurnRequest) => {
      const toolMessage = request.messages.find(
        (message) => message.role === 'tool' && message.name === 'agent_reach',
      );
      if (!toolMessage) {
        return {
          providerId: 'fake-reach-provider',
          model: 'fake',
          content: null,
          toolCalls: [
            {
              id: 'call-reach-login',
              type: 'function' as const,
              function: {
                name: 'agent_reach',
                arguments: JSON.stringify({
                  channel: 'instagram',
                  action: 'search',
                  query: 'nasa',
                }),
              },
            },
          ],
          durationMs: 1,
          tokenUsage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
          estimatedCostUsd: 0,
        };
      }
      expect(toolMessage.content).toContain('"code":"NEED_LOGIN"');
      return {
        providerId: 'fake-reach-provider',
        model: 'fake',
        content: JSON.stringify({
          answer: 'Instagram search requires login before profiles can be read.',
          insufficientEvidence: true,
          citedReviewIds: [],
          keyTakeaways: [],
        }),
        toolCalls: [],
        durationMs: 1,
        tokenUsage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
        estimatedCostUsd: 0,
      };
    });
    const user = authService.localSignUp({
      email: 'agent-reach-login@example.com',
      password: 'Password123!',
    });
    const response = await request(app.getHttpServer())
      .post('/api/v1/assistant/ask')
      .set('Authorization', `Bearer ${user.accessToken}`)
      .send({ question: 'Search Instagram for nasa' })
      .expect(201);

    expect(response.body.message.content).toContain('requires login');
    expect(response.body.insufficientEvidence).toBe(true);
    expect(response.body.toolEvents).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: 'agent_reach',
          success: false,
          summary: expect.stringContaining('NEED_LOGIN'),
        }),
      ]),
    );
  });
});
