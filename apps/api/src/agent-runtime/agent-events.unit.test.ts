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
    expect(statusEvents).toHaveLength(2);
    expect(statusEvents.every((event) => event.text.length <= 50)).toBe(true);
    expect(statusEvents.some((event) => event.text === 'Searching the web...')).toBe(true);
    expect(statusEvents.some((event) => event.text === 'Web search complete')).toBe(true);
    expect(
      statusEvents.some(
        (event) =>
          /understanding|planning|preparing your final answer/i.test(event.text) ||
          event.text.includes('Sensitive raw summary'),
      ),
    ).toBe(false);

    const toolEvents = events.filter((event) => event.type === 'tool');
    expect(toolEvents).toHaveLength(2);
    expect(toolEvents[0]).toMatchObject({
      tool_id: 'tool-1',
      display_name: 'Web Search',
      phase: 'search',
      text: 'Searching the web...',
      state: 'running',
    });
    expect(toolEvents[1]).toMatchObject({
      state: 'completed',
      text: 'Web search complete',
      duration_ms: 1200,
    });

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
    const runStarted = events.find((event) => event.type === 'run_started');
    expect(runStarted).toBeTruthy();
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

  it('forwards validated real tool progress and rejects invalid or duplicate progress', () => {
    const events: AgentStreamEvent[] = [];
    const emitter = new AgentEventEmitter({
      runId: 'run-progress',
      conversationId: 'conv-progress',
      sink: (event) => events.push(event),
    });
    emitter.startOperation('op-1', 'review_extractor');
    emitter.progress('op-1', 'review_extractor', {
      message: 'Extracting customer reviews...',
      current: 0,
      total: 1000,
      unit: 'reviews',
    });
    emitter.progress('op-1', 'review_extractor', {
      message: 'Extracting customer reviews...',
      current: 0,
      total: 1000,
      unit: 'reviews',
    });
    emitter.progress('op-1', 'review_extractor', {
      message: 'Extracting customer reviews...',
      current: 240,
      total: 1000,
      unit: 'reviews',
    });
    // Invalid progress must be rejected rather than displayed/guessed.
    emitter.progress('op-1', 'review_extractor', {
      message: 'Extracting customer reviews...',
      current: 1200,
      total: 1000,
      unit: 'reviews',
    });
    emitter.progress('op-1', 'review_extractor', {
      message: 'Extracting customer reviews...',
      current: -1,
      total: 1000,
      unit: 'reviews',
    });
    emitter.progress('op-1', 'review_extractor', {
      message: 'Extracting customer reviews...',
      current: 10,
      total: 0,
      unit: 'reviews',
    });
    emitter.progress('op-1', 'review_extractor', {
      message: 'Extracting customer reviews...',
      current: 10,
    });
    emitter.finishOperation('op-1', 'review_extractor', true, 4200);

    const progressEvents = events.filter((event) => event.type === 'status' && event.progress);
    expect(progressEvents).toHaveLength(2);
    expect(progressEvents.map((event) => event.type === 'status' && event.progress)).toEqual([
      { current: 0, total: 1000, unit: 'reviews' },
      { current: 240, total: 1000, unit: 'reviews' },
    ]);
    expect(
      progressEvents.every((event) => event.type === 'status' && event.operation_id === 'op-1'),
    ).toBe(true);
    const finished = events.find((event) => event.type === 'tool' && event.state === 'completed');
    expect(finished).toMatchObject({ operation_id: 'op-1', duration_ms: 4200 });
  });

  it('reports failed tool operations and cancels active operations on cancellation', () => {
    const failedEvents: AgentStreamEvent[] = [];
    const failedEmitter = new AgentEventEmitter({
      runId: 'run-fail',
      conversationId: 'conv-f',
      sink: (event) => failedEvents.push(event),
    });
    failedEmitter.forward({
      type: 'tool_call_started',
      runId: 'run-fail',
      toolCallId: 'tool-f',
      name: 'web_search',
      ts: '2026-12-26T00:00:00.000Z',
    });
    failedEmitter.forward({
      type: 'tool_call_finished',
      runId: 'run-fail',
      toolCallId: 'tool-f',
      name: 'web_search',
      success: false,
      summary: 'Search failed',
      durationMs: 500,
      ts: '2026-12-26T00:00:01.000Z',
    });
    expect(
      failedEvents.some(
        (event) =>
          event.type === 'tool' && event.state === 'failed' && event.text === 'Web search failed',
      ),
    ).toBe(true);
    expect(
      failedEvents.some(
        (event) =>
          event.type === 'status' && event.state === 'failed' && event.operation_id === 'tool-f',
      ),
    ).toBe(true);

    const cancelEvents: AgentStreamEvent[] = [];
    const cancelEmitter = new AgentEventEmitter({
      runId: 'run-cancel',
      conversationId: 'conv-c',
      sink: (event) => cancelEvents.push(event),
    });
    cancelEmitter.startOperation('op-c', 'search_products');
    cancelEmitter.forward({ type: 'run_cancelled', runId: 'run-cancel', reason: 'stopped' });
    cancelEmitter.status('search', 'Should not appear', 'running');
    expect(cancelEmitter.isTerminal()).toBe(true);
    expect(
      cancelEvents.some(
        (event) =>
          event.type === 'tool' && event.state === 'cancelled' && event.operation_id === 'op-c',
      ),
    ).toBe(true);
    expect(
      cancelEvents.some((event) => event.type === 'status' && event.state === 'cancelled'),
    ).toBe(true);
    expect(
      cancelEvents.some((event) => event.type === 'status' && event.text === 'Should not appear'),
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
    publisher.status('search', 'Searching the web...', 'running');
    const firstId = publisher.lastEventId!;
    publisher.status('compare', 'Comparing available products...', 'running');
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
