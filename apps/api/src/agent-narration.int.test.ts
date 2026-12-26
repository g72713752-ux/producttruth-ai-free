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
  delta?: string;
  message_id?: string;
  message?: { id?: string };
};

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

  it('emits typed, ordered, unique status/tool/content/done events and supports owner-scoped resume', async () => {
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
    expect(events.length).toBeGreaterThan(6);
    expect(new Set(ids).size).toBe(ids.length);

    const statusEvents = events.filter((event) => event.type === 'status');
    const toolEvents = events.filter((event) => event.type === 'tool');
    const contentEvents = events.filter((event) => event.type === 'content');
    const done = events.find((event) => event.type === 'done');
    expect(statusEvents.length).toBeGreaterThanOrEqual(3);
    expect(
      statusEvents.some((event) => event.phase === 'understand' && event.state === 'running'),
    ).toBe(true);
    expect(statusEvents.some((event) => event.phase === 'verify')).toBe(true);
    expect(
      statusEvents.every((event) => typeof event.text === 'string' && event.text.length <= 50),
    ).toBe(true);
    expect(toolEvents.some((event) => event.state === 'running')).toBe(true);
    expect(toolEvents.some((event) => event.state === 'completed')).toBe(true);
    expect(toolEvents.some((event) => event.display_name === 'Evidence Retrieval')).toBe(true);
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

    // Owner resume replays only events after Last-Event-ID and finishes cleanly.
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
  });

  it('answers simple conversation without exposing completed activity history or private reasoning', async () => {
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
    expect(events.every((event) => typeof event.text !== 'string' || event.text.length <= 50)).toBe(
      true,
    );
    const conversationId = events.find((event) => event.type === 'status')?.runId
      ? (
          await request(http)
            .get('/api/v1/assistant/conversations')
            .set('Authorization', `Bearer ${user.accessToken}`)
            .expect(200)
        ).body.items[0].id
      : null;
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
});
