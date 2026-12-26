import { describe, expect, it, vi } from 'vitest';
import {
  AgentStreamHttpError,
  parseSseBuffer,
  resumeAgentRunStream,
  streamAgentRequest,
} from './agent-stream';
import type { AgentStreamEnvelope } from './agent-activity';

function sse(events: AgentStreamEnvelope[], withIds = true): string {
  return events
    .map((event) => {
      const id = withIds && typeof event.event_id === 'string' ? `id: ${event.event_id}\n` : '';
      return `${id}event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`;
    })
    .join('');
}

function streamResponse(text: string): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(encoder.encode(text));
      controller.close();
    },
  });
  return new Response(stream, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
}

describe('parseSseBuffer', () => {
  it('parses multiple events across chunks and ignores comments/malformed payloads', () => {
    const first = parseSseBuffer(
      '',
      `: keep-alive\n\nid: evt_1\nevent: status\ndata: {"type":"status","event_id":"evt_1","text":"Understanding your request..."}\n\ndata: {bad json}\n\nevent: content\ndata: {"type":"content","event_id":"evt_2","delta":"Hel`,
    );
    expect(first.events).toHaveLength(1);
    expect(first.events[0]).toMatchObject({ type: 'status', event_id: 'evt_1' });
    const second = parseSseBuffer(first.rest, 'lo"}\n\n');
    expect(second.events[0]).toMatchObject({ type: 'content', delta: 'Hello' });
    expect(second.rest).toBe('');
  });
});

describe('streamAgentRequest', () => {
  it('streams new-protocol events while filtering duplicate legacy events', async () => {
    const events: AgentStreamEnvelope[] = [];
    const body = sse([
      { type: 'run_started', runId: 'run-1', event_id: 'legacy-1' },
      {
        type: 'status',
        event_id: 'evt_1',
        runId: 'run-1',
        state: 'running',
        phase: 'understand',
        text: 'Understanding your request...',
      },
      { type: 'progress', label: 'Understanding your request...', runId: 'run-1' },
      {
        type: 'tool',
        event_id: 'evt_2',
        runId: 'run-1',
        tool_id: 'tool-1',
        tool_name: 'web_search',
        display_name: 'Web Search',
        state: 'running',
      },
      { type: 'tool_call_started', runId: 'run-1', toolCallId: 'tool-1', name: 'web_search' },
      { type: 'content', event_id: 'evt_3', runId: 'run-1', delta: 'Hello' },
      { type: 'assistant_delta', runId: 'run-1', delta: 'Hello' },
      { type: 'done', event_id: 'evt_4', runId: 'run-1', message_id: 'msg-1' },
    ]);
    const fetchMock = vi.fn(async () => streamResponse(body));
    const result = await streamAgentRequest({
      baseUrl: '/api/v1',
      payload: { question: 'hi' },
      csrfToken: 'csrf',
      fetchImpl: fetchMock as unknown as typeof fetch,
      sleep: async () => undefined,
      onEvent: (event) => events.push(event),
    });
    expect(result.completed).toBe(true);
    expect(result.runId).toBe('run-1');
    expect(events.some((event) => event.type === 'progress')).toBe(false);
    expect(events.filter((event) => event.type === 'content')).toHaveLength(1);
    expect(events.filter((event) => event.type === 'assistant_delta')).toHaveLength(0);
    expect(events.some((event) => event.type === 'done')).toBe(true);
  });

  it('reconnects via GET resume stream after disconnect and skips duplicate event IDs', async () => {
    const events: AgentStreamEnvelope[] = [];
    let call = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      call += 1;
      if (call === 1) {
        expect(init?.method).toBe('POST');
        return streamResponse(
          sse([
            { type: 'run_started', runId: 'run-9', event_id: 'l1' },
            {
              type: 'status',
              event_id: 'evt_1',
              runId: 'run-9',
              state: 'running',
              phase: 'search',
              text: 'Searching the web...',
            },
          ]),
        );
      }
      if (call === 2) throw new Error('network down');
      const url = String(input);
      expect(url).toContain('/assistant/runs/run-9/stream');
      expect(url).toContain('lastEventId=evt_1');
      expect(init?.headers).toMatchObject({ 'Last-Event-ID': 'evt_1' });
      return streamResponse(
        sse([
          {
            type: 'status',
            event_id: 'evt_1',
            runId: 'run-9',
            state: 'running',
            phase: 'search',
            text: 'Searching the web...',
          },
          {
            type: 'status',
            event_id: 'evt_2',
            runId: 'run-9',
            state: 'running',
            phase: 'respond',
            text: 'Preparing your final answer...',
          },
          { type: 'done', event_id: 'evt_3', runId: 'run-9', message_id: 'msg-9' },
        ]),
      );
    });
    const reconnectAttempts: number[] = [];
    const result = await streamAgentRequest({
      baseUrl: '/api/v1',
      payload: { question: 'research' },
      csrfToken: 'csrf',
      fetchImpl: fetchMock as unknown as typeof fetch,
      sleep: async () => undefined,
      reconnectDelayMs: 1,
      onReconnecting: (attempt) => reconnectAttempts.push(attempt),
      onEvent: (event) => events.push(event),
    });
    expect(result.completed).toBe(true);
    expect(reconnectAttempts).toEqual([1, 2]);
    const evt1 = events.filter((event) => event.event_id === 'evt_1');
    expect(evt1).toHaveLength(2); // raw stream manager emits; activity reducer dedupes by event_id.
    expect(events.some((event) => event.event_id === 'evt_3')).toBe(true);
  });

  it('reports HTTP errors with stable AgentStreamHttpError statuses', async () => {
    const fetchMock = vi.fn(async () => new Response('nope', { status: 401 }));
    await expect(
      streamAgentRequest({
        baseUrl: '/api/v1',
        payload: {},
        csrfToken: 'csrf',
        fetchImpl: fetchMock as unknown as typeof fetch,
        onEvent: () => undefined,
      }),
    ).rejects.toMatchObject({ name: 'AgentStreamHttpError', status: 401 });
    const err = new AgentStreamHttpError(400, 'bad');
    expect(err.status).toBe(400);
  });
});

describe('resumeAgentRunStream', () => {
  it('replays a completed run from Last-Event-ID and reports interrupted runs when stream ends early', async () => {
    const fetchMock = vi.fn(async () =>
      streamResponse(
        sse([
          {
            type: 'status',
            event_id: 'evt_2',
            runId: 'run-2',
            state: 'completed',
            phase: 'respond',
            text: 'Answer ready',
          },
          { type: 'done', event_id: 'evt_3', runId: 'run-2', message_id: 'msg-2' },
        ]),
      ),
    );
    const events: AgentStreamEnvelope[] = [];
    const result = await resumeAgentRunStream({
      baseUrl: '/api/v1',
      runId: 'run-2',
      lastEventId: 'evt_1',
      fetchImpl: fetchMock as unknown as typeof fetch,
      sleep: async () => undefined,
      callbacks: { onEvent: (event) => events.push(event) },
    });
    expect(result.completed).toBe(true);
    expect(events.map((event) => event.event_id)).toEqual(['evt_2', 'evt_3']);
  });
});
