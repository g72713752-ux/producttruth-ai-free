import { describe, expect, it } from 'vitest';
import { AgentEventEmitter } from './agent-events';
import type { AgentStreamEvent } from './agent.types';

describe('AgentEventEmitter', () => {
  it('emits ordered new-protocol events with unique ids while preserving legacy events', () => {
    const events: AgentStreamEvent[] = [];
    const persisted: AgentStreamEvent[] = [];
    const emitter = new AgentEventEmitter({
      runId: 'run-1234567890',
      conversationId: 'conv-1',
      sink: (event) => events.push(event),
      persist: (event) => persisted.push(event),
    });

    emitter.forward({
      type: 'run_started',
      runId: 'run-1234567890',
      conversationId: 'conv-1',
      ts: '2026-12-26T00:00:00.000Z',
    });
    emitter.forward({
      type: 'tool_call_started',
      runId: 'run-1234567890',
      toolCallId: 'tool-1',
      name: 'web_search',
      ts: '2026-12-26T00:00:01.000Z',
    });
    emitter.forward({
      type: 'tool_call_finished',
      runId: 'run-1234567890',
      toolCallId: 'tool-1',
      name: 'web_search',
      success: true,
      summary: 'Sensitive raw summary https://secret.example should not appear in status',
      durationMs: 1200,
      ts: '2026-12-26T00:00:02.000Z',
    });
    emitter.forward({
      type: 'assistant_delta',
      runId: 'run-1234567890',
      delta: 'Hello',
    });
    emitter.forward({
      type: 'assistant_completed',
      runId: 'run-1234567890',
      conversationId: 'conv-1',
      message: { id: 'msg-1' } as never,
      verifiedCitations: [],
      insufficientEvidence: false,
      memoryNotice: null,
      toolEvents: [],
    });

    const statusEvents = events.filter((event) => event.type === 'status');
    expect(statusEvents.length).toBeGreaterThanOrEqual(3);
    expect(statusEvents.every((event) => event.text.length <= 50)).toBe(true);
    expect(statusEvents.some((event) => event.text === 'Searching the web...')).toBe(true);

    const toolEvents = events.filter((event) => event.type === 'tool');
    expect(toolEvents).toHaveLength(2);
    expect(toolEvents[0]).toMatchObject({
      tool_id: 'tool-1',
      display_name: 'Web Search',
      state: 'running',
    });
    expect(toolEvents[1]).toMatchObject({ state: 'completed', duration_ms: 1200 });

    const content = events.find((event) => event.type === 'content');
    expect(content).toMatchObject({ delta: 'Hello' });
    const done = events.find((event) => event.type === 'done');
    expect(done).toMatchObject({ message_id: 'msg-1' });
    expect(emitter.isTerminal()).toBe(true);

    const ids = events
      .map((event) => ('event_id' in event ? event.event_id : undefined))
      .filter((id): id is string => Boolean(id));
    expect(new Set(ids).size).toBe(ids.length);
    expect(events.some((event) => event.type === 'tool_call_started')).toBe(true);
    expect(events.some((event) => event.type === 'assistant_completed')).toBe(true);
    expect(persisted.some((event) => event.type === 'content')).toBe(false);
    expect(persisted.some((event) => event.type === 'done')).toBe(true);
  });

  it('suppresses repeated identical running status events', () => {
    const events: AgentStreamEvent[] = [];
    const emitter = new AgentEventEmitter({
      runId: 'run-1',
      conversationId: 'conv-1',
      sink: (event) => events.push(event),
    });
    emitter.status('search', 'Searching the web...', 'running');
    emitter.status('search', 'Searching the web...', 'running');
    emitter.status('search', 'Searching the web...', 'running');
    expect(events.filter((event) => event.type === 'status')).toHaveLength(1);
  });

  it('emits cancellation and failure events and stops further activity', () => {
    const events: AgentStreamEvent[] = [];
    const emitter = new AgentEventEmitter({
      runId: 'run-2',
      conversationId: 'conv-2',
      sink: (event) => events.push(event),
    });
    emitter.forward({ type: 'run_cancelled', runId: 'run-2', reason: 'cancelled' });
    emitter.status('search', 'Should not appear', 'running');
    expect(emitter.isTerminal()).toBe(true);
    expect(events.some((event) => event.type === 'status' && event.state === 'cancelled')).toBe(
      true,
    );
    expect(events.some((event) => event.type === 'run_cancelled')).toBe(true);
    expect(
      events.some((event) => event.type === 'status' && event.text === 'Should not appear'),
    ).toBe(false);
  });
});

describe('AgentRunHub', () => {
  it('replays events after lastEventId, isolates users, and closes subscribers on terminal events', async () => {
    const { agentRunHub } = await import('./agent-events');
    const received: AgentStreamEvent[] = [];
    let closed = false;
    agentRunHub.register('hub-run-1', 'user-a', 'conv-a');
    const publisher = new AgentEventEmitter({
      runId: 'hub-run-1',
      conversationId: 'conv-a',
      publish: (event) => agentRunHub.publish('hub-run-1', event),
    });
    expect(
      agentRunHub.subscribe(
        'hub-run-1',
        'user-b',
        undefined,
        () => undefined,
        () => undefined,
      ),
    ).toBeNull();
    publisher.status('understand', 'Understanding your request...', 'running');
    const firstId = publisher.lastEventId!;
    publisher.status('plan', 'Planning the best approach...', 'running');
    const unsub = agentRunHub.subscribe(
      'hub-run-1',
      'user-a',
      firstId,
      (event) => received.push(event),
      () => {
        closed = true;
      },
    );
    expect(unsub).toBeTypeOf('function');
    expect(received).toHaveLength(1);
    publisher.done('msg-9');
    expect(closed).toBe(true);
    expect(received.some((event) => event.type === 'done')).toBe(true);
  });
});
