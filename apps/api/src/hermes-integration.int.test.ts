import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppModule } from './app.module';
import { AuthService } from './auth/auth.service';
import { AgentRuntimeService } from './agent-runtime/agent-runtime.service';
import { DataStoreService } from './common/data-store.service';

describe('Hermes Browser + Persistent Memory API Multi-User Isolation', () => {
  let app: INestApplication;
  let store: DataStoreService;
  let authService: AuthService;
  let agentRuntime: AgentRuntimeService;
  let memoryDir: string;
  let testServer: http.Server;
  let testOrigin = '';

  beforeAll(async () => {
    memoryDir = mkdtempSync(join(tmpdir(), 'pt-api-hermes-mem-'));

    testServer = http.createServer((req, res) => {
      if (req.url === '/user-a') {
        res.writeHead(200, {
          'Content-Type': 'text/html',
          'Set-Cookie': 'pt_tenant=user_a_cookie; Path=/',
        });
        res.end(
          '<html><head><title>User A Private Page</title></head><body><h1>SecretReviewA</h1><script>localStorage.setItem("token", "secret-A");</script></body></html>',
        );
        return;
      }
      if (req.url === '/user-b') {
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end(
          '<html><head><title>User B Public Page</title></head><body><h1>PublicPageB</h1></body></html>',
        );
        return;
      }
      res.writeHead(404);
      res.end('Not found');
    });
    await new Promise<void>((resolveListen) => testServer.listen(0, '127.0.0.1', resolveListen));
    testOrigin = `http://127.0.0.1:${(testServer.address() as AddressInfo).port}`;

    process.env.NODE_ENV = 'test';
    process.env.PERSISTENCE_MODE = 'local-memory';
    process.env.QUEUE_MODE = 'in-memory';
    process.env.SCRAPING_PROVIDER = 'browser';
    process.env.BROWSER_ENABLED = 'true';
    process.env.BROWSER_PROVIDER = 'local';
    process.env.BROWSER_MAX_CONCURRENCY = '2';
    process.env.ASSISTANT_BROWSER_TOOLS_ENABLED = 'true';
    process.env.AGENT_ENABLED = 'true';
    process.env.MEMORY_ENABLED = 'true';
    process.env.MEMORY_USER_PROFILE_ENABLED = 'true';
    process.env.MEMORY_WRITE_APPROVAL = 'true';
    process.env.MEMORY_DATA_DIR = memoryDir;
    process.env.AI_PROVIDER = 'mock';

    const modRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = modRef.createNestApplication();
    app.setGlobalPrefix('api/v1');
    await app.init();

    store = app.get(DataStoreService);
    authService = app.get(AuthService);
    agentRuntime = app.get(AgentRuntimeService);
    store.resetForTests();
  });

  afterAll(async () => {
    await app?.close();
    testServer?.closeAllConnections?.();
    await new Promise<void>((resolveClose) => testServer.close(() => resolveClose()));
    if (memoryDir) rmSync(memoryDir, { recursive: true, force: true });
  });

  it(
    'isolates persistent memory, write approvals, session_search, and Chromium browser sessions across User A and User B',
    { timeout: 60000 },
    async () => {
      const server = app.getHttpServer();
      const userA = authService.localSignUp({
        email: 'hermes-user-a@example.com',
        password: 'Password123!',
      });
      const userB = authService.localSignUp({
        email: 'hermes-user-b@example.com',
        password: 'Password123!',
      });

      // 1. User A stages a memory write (approval required) -> User B cannot see or approve it
      const stageA = await request(server)
        .post('/api/v1/assistant/memory')
        .set('Authorization', `Bearer ${userA.accessToken}`)
        .send({
          target: 'user',
          action: 'add',
          content: 'Prefers USB-C charging and under 250g headphones.',
        })
        .expect(201);
      expect(stageA.body.staged).toBe(true);
      const pendingId = stageA.body.pending_id as string;

      const pendingB = await request(server)
        .get('/api/v1/assistant/memory/pending')
        .set('Authorization', `Bearer ${userB.accessToken}`)
        .expect(200);
      expect(pendingB.body.items).toHaveLength(0);

      // Approve for User A -> User A sees entry, User B memory remains empty
      const approvedA = await request(server)
        .post(`/api/v1/assistant/memory/pending/${pendingId}/approve`)
        .set('Authorization', `Bearer ${userA.accessToken}`)
        .expect(201);
      expect(approvedA.body.success).toBe(true);

      const memA = await request(server)
        .get('/api/v1/assistant/memory')
        .set('Authorization', `Bearer ${userA.accessToken}`)
        .expect(200);
      expect(memA.body.user.entries).toContain('Prefers USB-C charging and under 250g headphones.');

      const memB = await request(server)
        .get('/api/v1/assistant/memory')
        .set('Authorization', `Bearer ${userB.accessToken}`)
        .expect(200);
      expect(memB.body.user.entries).toHaveLength(0);

      // 2. Assistant ask + session_search isolation + <memory-context> fence stripping
      const productId = store.newId();
      const now = new Date().toISOString();
      store.mutateLocalState((s) => {
        s.products.push({
          id: productId,
          name: 'Hermes Test Headphones',
          brand: 'AudioTest',
          category: 'electronics',
          description: null,
          image_url: null,
          created_at: now,
          updated_at: now,
        });
      });
      const askA = await request(server)
        .post('/api/v1/assistant/ask')
        .set('Authorization', `Bearer ${userA.accessToken}`)
        .send({
          productIds: [productId],
          question: 'Does the battery support USB-C charging well?',
        })
        .expect(201);
      expect(askA.body.message.content).not.toContain('<memory-context>');

      const searchA = await request(server)
        .get('/api/v1/assistant/sessions/search?q=USB-C')
        .set('Authorization', `Bearer ${userA.accessToken}`)
        .expect(200);
      expect(searchA.body.total).toBeGreaterThanOrEqual(1);

      const searchB = await request(server)
        .get('/api/v1/assistant/sessions/search?q=USB-C')
        .set('Authorization', `Bearer ${userB.accessToken}`)
        .expect(200);
      expect(searchB.body.total).toBe(0);

      // 3. Simultaneous isolated browser sessions for User A and User B; webpage content NEVER enters memory
      const execA = await agentRuntime.executeAssistantBrowserAction({
        userId: userA.user.userId,
        allowedOrigins: [testOrigin],
        input: {
          session: 'shared-name',
          code: `# Navigate User A\nnew_tab("${testOrigin}/user-a")\nwait_for_load()\njs("document.cookie")`,
        },
      });
      expect(execA.success).toBe(true);
      expect(execA.sessionKey).toBe(`${userA.user.userId}::shared-name`);
      expect(execA.output).toContain('user_a_cookie');

      const execB = await agentRuntime.executeAssistantBrowserAction({
        userId: userB.user.userId,
        allowedOrigins: [testOrigin],
        input: {
          session: 'shared-name',
          code: `# Navigate User B\nnew_tab("${testOrigin}/user-b")\nwait_for_load()\njs("document.cookie")`,
        },
      });
      expect(execB.success).toBe(true);
      expect(execB.sessionKey).toBe(`${userB.user.userId}::shared-name`);
      expect(execB.output).not.toContain('user_a_cookie');

      // Confirm scraped page text was NEVER auto-saved into User A's persistent memory
      const memAAfter = await request(server)
        .get('/api/v1/assistant/memory')
        .set('Authorization', `Bearer ${userA.accessToken}`)
        .expect(200);
      expect(JSON.stringify(memAAfter.body.memory.entries)).not.toContain('SecretReviewA');

      // 4. Multi-step agent chat loop invokes memory & session_search tools, enforces idempotency, and streams SSE
      const memAgentRes = await request(server)
        .post('/api/v1/assistant/ask')
        .set('Authorization', `Bearer ${userA.accessToken}`)
        .send({
          conversationId: askA.body.conversationId,
          productIds: [productId],
          question: 'Remember I prefer lightweight headband headphones.',
          idempotencyKey: 'idem-key-1',
        })
        .expect(201);
      expect(
        memAgentRes.body.toolEvents.some(
          (e: { name: string; success: boolean }) => e.name === 'memory' && e.success,
        ),
      ).toBe(true);

      // Replaying same idempotencyKey must not duplicate messages
      const replayRes = await request(server)
        .post('/api/v1/assistant/ask')
        .set('Authorization', `Bearer ${userA.accessToken}`)
        .send({
          conversationId: askA.body.conversationId,
          productIds: [productId],
          question: 'Remember I prefer lightweight headband headphones.',
          idempotencyKey: 'idem-key-1',
        })
        .expect(201);
      expect(replayRes.body.idempotentReplay).toBe(true);

      const convAfterReplay = await request(server)
        .get(`/api/v1/assistant/conversations/${askA.body.conversationId}`)
        .set('Authorization', `Bearer ${userA.accessToken}`)
        .expect(200);
      expect(convAfterReplay.body.messages).toHaveLength(4);

      // Streaming SSE turn triggers session_search tool and emits lifecycle events
      const streamRes = await request(server)
        .post('/api/v1/assistant/ask/stream')
        .set('Authorization', `Bearer ${userA.accessToken}`)
        .send({
          productIds: [productId],
          question: 'Search my past conversation about USB-C battery.',
        })
        .expect(200);
      expect(streamRes.headers['content-type']).toContain('text/event-stream');
      expect(streamRes.text).toContain('event: run_started');
      expect(streamRes.text).toContain('event: tool_call_started');
      expect(streamRes.text).toContain('session_search');
      expect(streamRes.text).toContain('event: assistant_completed');
    },
  );
});
