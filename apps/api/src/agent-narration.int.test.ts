import 'reflect-metadata';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AppModule } from './app.module';
import { AuthService } from './auth/auth.service';
import { DataStoreService } from './common/data-store.service';

type StreamEvent = {
  type: string;
  event_id?: string;
  runId?: string;
  sequence?: number;
  state?: string;
  phase?: string;
  text?: string;
  display_name?: string;
  tool_name?: string;
  tool_id?: string;
  operation_id?: string;
  progress?: { current?: number; total?: number; unit?: string };
  delta?: string;
  message_id?: string;
  message?: { id?: string };
  label?: string;
};

const GENERIC_PLACEHOLDER =
  /understanding your request|planning the best approach|preparing your final answer/i;

function parseEvents(sse: string): { events: StreamEvent[]; ids: string[] } {
  const events: StreamEvent[] = [];
  const ids: string[] = [];
  for (const block of sse.split(/\r?\n\r?\n/)) {
    const idLine = block.split(/\r?\n/).find((line) => line.startsWith('id: '));
    if (idLine) ids.push(idLine.slice(4));
    const dataLine = block.split(/\r?\n/).find((line) => line.startsWith('data: '));
    if (!dataLine) continue;
    try {
      const parsed = JSON.parse(dataLine.slice(6)) as StreamEvent;
      if (parsed && typeof parsed.type === 'string') events.push(parsed);
    } catch {
      // ignore comments/keep-alives
    }
  }
  return { events, ids };
}

describe('Agent status narration stream integration', () => {
  let app: INestApplication;
  let store: DataStoreService;
  let authService: AuthService;

  beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    process.env.PERSISTENCE_MODE = 'local-memory';
    process.env.QUEUE_MODE = 'in-memory';
    process.env.SCRAPING_PROVIDER = 'fixture';
    process.env.STAGEHAND_ENABLED = 'false';
    process.env.AI_PROVIDER = 'mock';
    process.env.AGENT_ENABLED = 'true';
    process.env.DATABASE_URL = '';

    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    app.setGlobalPrefix('api/v1');
    await app.init();
    store = app.get(DataStoreService);
    authService = app.get(AuthService);
  });

  beforeEach(() => {
    store.resetForTests();
  });

  afterAll(async () => {
    await app?.close();
  });

  it('emits typed, ordered, unique status/tool/content/done events driven by real research tools and supports owner-scoped resume', async () => {
    const http = app.getHttpServer();
    const userA = authService.localSignUp({
      email: 'narration-a@example.com',
      password: 'Password123!',
    });
    const userB = authService.localSignUp({
      email: 'narration-b@example.com',
      password: 'Password123!',
    });

    const stream = await request(http)
      .post('/api/v1/assistant/ask/stream')
      .set('Authorization', `Bearer ${userA.accessToken}`)
      .send({ question: 'Research the sample headphones' })
      .expect(200);
    expect(stream.headers['content-type']).toContain('text/event-stream');
    const { events, ids } = parseEvents(stream.text);
    expect(events.length).toBeGreaterThan(4);
    expect(new Set(ids).size).toBe(ids.length);

    const statusEvents = events.filter((event) => event.type === 'status');
    const toolEvents = events.filter((event) => event.type === 'tool');
    const contentEvents = events.filter((event) => event.type === 'content');
    const done = events.find((event) => event.type === 'done');
    expect(statusEvents.length).toBeGreaterThanOrEqual(2);
    expect(
      statusEvents.every(
        (event) =>
          typeof event.text === 'string' &&
          event.text.length <= 50 &&
          !GENERIC_PLACEHOLDER.test(event.text),
      ),
    ).toBe(true);
    expect(toolEvents.length).toBeGreaterThanOrEqual(2);
    expect(toolEvents.some((event) => event.state === 'running')).toBe(true);
    expect(toolEvents.some((event) => event.state === 'completed')).toBe(true);
    expect(toolEvents.some((event) => event.display_name === 'Evidence Retrieval')).toBe(true);
    // The first visible typed narration is the actual tool that ran.
    const firstTool = toolEvents.find(
      (event) => event.state === 'running' && event.tool_name === 'evidence',
    );
    expect(firstTool).toBeTruthy();
    expect(firstTool?.operation_id).toBeTruthy();
    expect(
      statusEvents.some(
        (event) =>
          event.operation_id === firstTool?.operation_id &&
          event.text === 'Reading collected reviews...',
      ),
    ).toBe(true);
    expect(contentEvents.length).toBeGreaterThan(0);
    expect(done?.message_id).toBeTruthy();

    const sequenced = events.filter((event) => typeof event.sequence === 'number');
    for (let index = 1; index < sequenced.length; index += 1) {
      expect(sequenced[index]!.sequence!).toBeGreaterThanOrEqual(sequenced[index - 1]!.sequence!);
    }

    const runId = events.find((event) => event.runId)!.runId!;
    const firstEventId = events.find((event) => event.event_id)!.event_id!;

    // Unauthenticated / cross-user resume is rejected.
    await request(http).get(`/api/v1/assistant/runs/${runId}/stream`).expect(401);
    await request(http)
      .get(`/api/v1/assistant/runs/${runId}/stream`)
      .set('Authorization', `Bearer ${userB.accessToken}`)
      .expect(404);
    await request(http)
      .post(`/api/v1/assistant/runs/${runId}/stop`)
      .set('Authorization', `Bearer ${userB.accessToken}`)
      .expect(404);

    // Owner resume replays only activity events after Last-Event-ID and finishes cleanly.
    const resumed = await request(http)
      .get(`/api/v1/assistant/runs/${runId}/stream?lastEventId=${encodeURIComponent(firstEventId)}`)
      .set('Authorization', `Bearer ${userA.accessToken}`)
      .expect(200);
    const resumedParsed = parseEvents(resumed.text);
    expect(resumedParsed.events.some((event) => event.type === 'done')).toBe(true);
    expect(resumedParsed.ids).not.toContain(firstEventId);
    expect(new Set(resumedParsed.ids).size).toBe(resumedParsed.ids.length);

    // Stored run metadata contains activity events and is owner-scoped.
    const runStatus = await request(http)
      .get(`/api/v1/assistant/runs/${runId}`)
      .set('Authorization', `Bearer ${userA.accessToken}`)
      .expect(200);
    expect(runStatus.body.running).toBe(false);
    expect(Array.isArray(runStatus.body.events)).toBe(true);
    expect(runStatus.body.events.length).toBeGreaterThan(0);
    expect(
      (runStatus.body.events as StreamEvent[]).some(
        (event) => event.type === 'tool' && event.operation_id === firstTool?.operation_id,
      ),
    ).toBe(true);
  });

  it('answers a simple conversation with genuine generation status only and no activity history', async () => {
    const http = app.getHttpServer();
    const user = authService.localSignUp({
      email: 'narration-simple@example.com',
      password: 'Password123!',
    });
    const stream = await request(http)
      .post('/api/v1/assistant/ask/stream')
      .set('Authorization', `Bearer ${user.accessToken}`)
      .send({ question: 'yo' })
      .expect(200);
    const { events } = parseEvents(stream.text);
    expect(events.some((event) => event.type === 'done')).toBe(true);
    const statusEvents = events.filter((event) => event.type === 'status');
    expect(statusEvents.length).toBeGreaterThan(0);
    expect(
      statusEvents.every(
        (event) =>
          typeof event.text === 'string' &&
          event.text.length <= 50 &&
          !GENERIC_PLACEHOLDER.test(event.text) &&
          (event.phase === 'model' || event.phase === 'respond'),
      ),
    ).toBe(true);
    expect(events.some((event) => event.type === 'tool')).toBe(false);
    expect(events.some((event) => event.type === 'status' && event.progress)).toBe(false);
    expect(events.some((event) => event.type === 'progress')).toBe(false);

    const conversationId = (
      await request(http)
        .get('/api/v1/assistant/conversations')
        .set('Authorization', `Bearer ${user.accessToken}`)
        .expect(200)
    ).body.items[0].id;
    expect(conversationId).toBeTruthy();
    const conv = await request(http)
      .get(`/api/v1/assistant/conversations/${conversationId}`)
      .set('Authorization', `Bearer ${user.accessToken}`)
      .expect(200);
    const assistantMessage = conv.body.messages.find(
      (message: { role: string }) => message.role === 'assistant',
    );
    expect(assistantMessage.model_metadata.activityEvents ?? []).toEqual([]);
  });

  it('streams real progress callbacks from the production document-analysis operation', async () => {
    const http = app.getHttpServer();
    const user = authService.localSignUp({
      email: 'narration-progress@example.com',
      password: 'Password123!',
    });
    const text = Array.from(
      { length: 120 },
      (_, index) => `Line ${index + 1}: battery life and sound quality review notes`,
    ).join('\n');
    const stream = await request(http)
      .post('/api/v1/assistant/ask/stream')
      .set('Authorization', `Bearer ${user.accessToken}`)
      .send({ question: 'Summarize this file', file: { name: 'notes.txt', text } })
      .expect(200);
    const { events, ids } = parseEvents(stream.text);
    expect(new Set(ids).size).toBe(ids.length);

    const toolEvents = events.filter(
      (event) => event.type === 'tool' && event.tool_name === 'document_analysis',
    );
    expect(toolEvents).toHaveLength(2);
    const operationId = toolEvents[0]!.operation_id!;
    expect(toolEvents[0]).toMatchObject({
      state: 'running',
      display_name: 'Document Analysis',
      phase: 'file',
      text: 'Analyzing your uploaded file...',
    });
    expect(toolEvents[1]).toMatchObject({
      state: 'completed',
      operation_id: operationId,
      text: 'Document analyzed',
    });

    const progressStatuses = events.filter(
      (event) => event.type === 'status' && event.operation_id === operationId && event.progress,
    );
    expect(progressStatuses.length).toBeGreaterThanOrEqual(2);
    expect(progressStatuses.every((event) => event.progress?.unit === 'lines')).toBe(true);
    expect(progressStatuses.every((event) => event.progress?.total === 120)).toBe(true);
    const currents = progressStatuses.map((event) => event.progress?.current);
    expect(currents[0]).toBe(0);
    expect(currents).toContain(50);
    expect(currents).toContain(100);
    expect(currents).toEqual([...currents].sort((a, b) => (a ?? 0) - (b ?? 0)));
    expect(statusTextOrderValid(events, operationId)).toBe(true);
    expect(events.some((event) => event.type === 'done')).toBe(true);
    expect(events.every((event) => !event.text || !GENERIC_PLACEHOLDER.test(event.text))).toBe(
      true,
    );
  });

  it('records multiple genuine tool operations in their actual execution order', async () => {
    const http = app.getHttpServer();
    const user = authService.localSignUp({
      email: 'narration-multi@example.com',
      password: 'Password123!',
    });
    const stream = await request(http)
      .post('/api/v1/assistant/ask/stream')
      .set('Authorization', `Bearer ${user.accessToken}`)
      .send({
        question:
          'Compare both synthetic sample products on Amazon and Flipkart. What do the reviews tell us?',
      })
      .expect(200);
    const { events } = parseEvents(stream.text);
    const tools = events.filter((event) => event.type === 'tool');
    const started = tools.filter((event) => event.state === 'running');
    const completed = tools.filter((event) => event.state === 'completed');
    expect(started.length).toBeGreaterThanOrEqual(2);
    expect(completed.length).toBe(started.length);
    expect(new Set(started.map((event) => event.operation_id)).size).toBe(started.length);
    const startedAt = started.map((event) => event.sequence ?? 0);
    expect(startedAt).toEqual([...startedAt].sort((a, b) => a - b));
    const completedIds = completed.map((event) => event.operation_id).sort();
    const startedIds = started.map((event) => event.operation_id).sort();
    expect(completedIds).toEqual(startedIds);
    expect(events.some((event) => event.type === 'done')).toBe(true);
  });
});

function statusTextOrderValid(events: StreamEvent[], operationId: string): boolean {
  const relevant = events.filter(
    (event) => event.type === 'status' && event.operation_id === operationId,
  );
  const sequences = relevant.map((event) => event.sequence ?? 0);
  return sequences.every((sequence, index) => index === 0 || sequence >= sequences[index - 1]!);
}
