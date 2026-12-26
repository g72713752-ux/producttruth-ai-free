import { describe, expect, it } from 'vitest';
import {
  activityItemsForDisplay,
  applyAgentEvent,
  beginAgentRequest,
  createAgentActivityState,
  formatActivityDuration,
  formatAgentProgress,
  markInterrupted,
  markReconnecting,
  setActivityDisplayMode,
  setActivityExpanded,
  settlePersistedActivity,
  shouldShowCompletedActivity,
} from './agent-activity';

describe('agent activity state manager', () => {
  it('starts a request without seeding fake placeholder activity', () => {
    const initial = beginAgentRequest(createAgentActivityState(), 'conv-1');
    expect(initial).toMatchObject({
      lifecycle: 'REQUEST_RECEIVED',
      isAgentRunning: true,
      currentPhase: null,
      activeStatus: null,
      conversationId: 'conv-1',
      connectionState: 'connecting',
    });
    expect(initial.executionStartedAt).toBeTruthy();
    expect(initial.statusHistory).toHaveLength(0);
    expect(initial.activeTools).toHaveLength(0);
  });

  it('tracks real status, tool start/progress/completion, content streaming, and completion', () => {
    let state = beginAgentRequest(createAgentActivityState(), 'conv-1');
    state = applyAgentEvent(state, {
      type: 'status',
      event_id: 'evt_1',
      sequence: 1,
      state: 'running',
      phase: 'model',
      text: 'Generating response...',
      timestamp: '2026-12-26T00:00:01.000Z',
    });
    expect(state.currentPhase).toBe('model');
    expect(state.activeStatus).toBe('Generating response...');
    expect(state.lifecycle).toBe('AGENT_RUNNING');

    state = applyAgentEvent(state, {
      type: 'tool',
      event_id: 'evt_2',
      sequence: 2,
      tool_id: 'tool-1',
      operation_id: 'tool-1',
      tool_name: 'review_extractor',
      display_name: 'Review Extraction',
      phase: 'retrieve',
      text: 'Extracting customer reviews...',
      state: 'running',
      timestamp: '2026-12-26T00:00:02.000Z',
    });
    expect(state.lifecycle).toBe('TOOL_EXECUTION');
    expect(state.activeTools).toHaveLength(1);
    expect(state.activeTools[0]?.displayName).toBe('Review Extraction');
    expect(state.activeOperationId).toBe('tool-1');

    state = applyAgentEvent(state, {
      type: 'status',
      event_id: 'evt_3',
      sequence: 3,
      operation_id: 'tool-1',
      phase: 'retrieve',
      state: 'running',
      text: 'Extracting customer reviews...',
      progress: { current: 240, total: 1000, unit: 'reviews' },
      timestamp: '2026-12-26T00:00:03.000Z',
    });
    expect(state.activeProgress).toEqual({ current: 240, total: 1000, unit: 'reviews' });
    expect(state.activeTools[0]?.progress).toEqual({ current: 240, total: 1000, unit: 'reviews' });
    expect(formatAgentProgress(state.activeProgress!)).toBe('240 of 1,000 reviews');

    // Invalid progress from an untrusted payload is ignored rather than invented.
    state = applyAgentEvent(state, {
      type: 'status',
      event_id: 'evt_3b',
      sequence: 4,
      operation_id: 'tool-1',
      phase: 'retrieve',
      state: 'running',
      text: 'Extracting customer reviews...',
      progress: { current: 5000, total: 1000, unit: 'reviews' },
      timestamp: '2026-12-26T00:00:03.500Z',
    });
    expect(state.activeProgress).toEqual({ current: 240, total: 1000, unit: 'reviews' });

    state = applyAgentEvent(state, {
      type: 'tool',
      event_id: 'evt_4',
      sequence: 5,
      tool_id: 'tool-1',
      operation_id: 'tool-1',
      tool_name: 'review_extractor',
      display_name: 'Review Extraction',
      phase: 'retrieve',
      text: 'Customer reviews extracted',
      state: 'completed',
      duration_ms: 1200,
      timestamp: '2026-12-26T00:00:04.000Z',
    });
    expect(state.activeTools).toHaveLength(0);
    expect(state.completedTools).toHaveLength(1);
    expect(state.completedTools[0]?.durationMs).toBe(1200);
    expect(state.activeOperationId).toBeNull();
    expect(state.lifecycle).toBe('TOOL_COMPLETED');

    state = applyAgentEvent(state, {
      type: 'status',
      event_id: 'evt_5',
      sequence: 6,
      phase: 'respond',
      state: 'running',
      text: 'Writing your response...',
      timestamp: '2026-12-26T00:00:05.000Z',
    });
    expect(state.activeStatus).toBe('Writing your response...');
    state = applyAgentEvent(state, {
      type: 'content',
      event_id: 'evt_6',
      sequence: 7,
      delta: 'Hello',
      timestamp: '2026-12-26T00:00:05.500Z',
    });
    expect(state.sawContentEvents).toBe(true);
    expect(state.isStreamingResponse).toBe(true);
    expect(state.lifecycle).toBe('CONTENT_STREAMING');

    state = applyAgentEvent(state, {
      type: 'done',
      event_id: 'evt_7',
      sequence: 8,
      message_id: 'msg-1',
      timestamp: '2026-12-26T00:00:08.400Z',
    });
    expect(state.lifecycle).toBe('COMPLETED');
    expect(state.isAgentRunning).toBe(false);
    expect(state.isStreamingResponse).toBe(false);
    expect(state.executionCompletedAt).toBe('2026-12-26T00:00:08.400Z');
    expect(state.statusHistory.every((item) => item.state === 'completed')).toBe(true);
  });

  it('handles new-protocol cancelled/failed statuses as terminal and failed tool status as non-terminal', () => {
    let cancelled = beginAgentRequest(createAgentActivityState('conv-c'));
    cancelled = applyAgentEvent(cancelled, {
      type: 'status',
      event_id: 'c1',
      sequence: 1,
      phase: 'cancel',
      state: 'cancelled',
      text: 'Stopped',
      timestamp: '2026-12-26T00:00:01.000Z',
    });
    expect(cancelled.lifecycle).toBe('CANCELLED');
    expect(cancelled.isCancelled).toBe(true);
    expect(cancelled.isAgentRunning).toBe(false);
    expect(cancelled.activeStatus).toBe('Stopped');

    let failed = beginAgentRequest(createAgentActivityState('conv-f'));
    failed = applyAgentEvent(failed, {
      type: 'status',
      event_id: 'f1',
      sequence: 1,
      phase: 'error',
      state: 'failed',
      text: 'Unable to complete the request',
      timestamp: '2026-12-26T00:00:01.000Z',
    });
    expect(failed.lifecycle).toBe('FAILED');
    expect(failed.isAgentRunning).toBe(false);
    expect(failed.errorMessage).toContain('Unable to complete');

    let toolFailed = beginAgentRequest(createAgentActivityState('conv-t'));
    toolFailed = applyAgentEvent(toolFailed, {
      type: 'tool',
      event_id: 't1',
      sequence: 1,
      tool_id: 'tool-x',
      operation_id: 'tool-x',
      tool_name: 'web_search',
      display_name: 'Web Search',
      phase: 'search',
      text: 'Searching the web...',
      state: 'running',
      timestamp: '2026-12-26T00:00:01.000Z',
    });
    toolFailed = applyAgentEvent(toolFailed, {
      type: 'tool',
      event_id: 't2',
      sequence: 2,
      tool_id: 'tool-x',
      operation_id: 'tool-x',
      tool_name: 'web_search',
      display_name: 'Web Search',
      phase: 'search',
      text: 'Web search failed',
      state: 'failed',
      timestamp: '2026-12-26T00:00:02.000Z',
    });
    toolFailed = applyAgentEvent(toolFailed, {
      type: 'status',
      event_id: 't3',
      sequence: 3,
      operation_id: 'tool-x',
      tool_call_id: 'tool-x',
      phase: 'search',
      state: 'failed',
      text: 'Web search failed',
      timestamp: '2026-12-26T00:00:02.100Z',
    } as never);
    expect(toolFailed.failedTools).toHaveLength(1);
    expect(toolFailed.lifecycle).toBe('TOOL_FAILED');
    expect(toolFailed.isAgentRunning).toBe(true);
    // Agent can continue after a tool failure; a subsequent real event still applies.
    toolFailed = applyAgentEvent(toolFailed, {
      type: 'status',
      event_id: 't4',
      sequence: 4,
      phase: 'model',
      state: 'running',
      text: 'Generating response...',
      timestamp: '2026-12-26T00:00:03.000Z',
    });
    expect(toolFailed.lifecycle).toBe('AGENT_RUNNING');
  });

  it('deduplicates event IDs, ignores stale/out-of-order updates and events from previous runs', () => {
    let state = createAgentActivityState('conv-1');
    state = applyAgentEvent(state, {
      type: 'status',
      event_id: 'evt_1',
      runId: 'run-a',
      sequence: 2,
      state: 'running',
      phase: 'search',
      text: 'Searching the web...',
      timestamp: '2026-12-26T00:00:02.000Z',
    });
    const before = state;
    state = applyAgentEvent(state, {
      type: 'status',
      event_id: 'evt_1',
      runId: 'run-a',
      sequence: 2,
      state: 'running',
      phase: 'search',
      text: 'Searching the web...',
      timestamp: '2026-12-26T00:00:02.000Z',
    });
    expect(state).toBe(before);
    state = applyAgentEvent(state, {
      type: 'status',
      event_id: 'evt_old',
      runId: 'run-a',
      sequence: 1,
      state: 'running',
      phase: 'model',
      text: 'Generating response...',
      timestamp: '2026-12-26T00:00:01.000Z',
    });
    expect(state.activeStatus).toBe('Searching the web...');
    // Stale event from a previous run is rejected.
    state = applyAgentEvent(state, {
      type: 'status',
      event_id: 'evt_other_run',
      runId: 'run-old',
      sequence: 9,
      state: 'running',
      phase: 'search',
      text: 'Searching product listings...',
      timestamp: '2026-12-26T00:00:09.000Z',
    });
    expect(state.activeStatus).toBe('Searching the web...');

    // Tool completion arrives before a delayed duplicate running event.
    state = applyAgentEvent(state, {
      type: 'tool',
      event_id: 'evt_tool_done',
      runId: 'run-a',
      sequence: 4,
      tool_id: 'tool-1',
      tool_name: 'web_search',
      display_name: 'Web Search',
      text: 'Web search complete',
      state: 'completed',
      timestamp: '2026-12-26T00:00:04.000Z',
    });
    state = applyAgentEvent(state, {
      type: 'tool',
      event_id: 'evt_tool_start_late',
      runId: 'run-a',
      sequence: 3,
      tool_id: 'tool-1',
      tool_name: 'web_search',
      display_name: 'Web Search',
      text: 'Searching the web...',
      state: 'running',
      timestamp: '2026-12-26T00:00:03.000Z',
    });
    expect(state.activeTools).toHaveLength(0);
    expect(state.completedTools).toHaveLength(1);
  });

  it('handles failed tools, failed runs, cancellation, reconnection, interruption, and legacy events', () => {
    let state = beginAgentRequest(createAgentActivityState('conv-1'));
    state = applyAgentEvent(state, {
      type: 'tool',
      event_id: 'evt_t1',
      sequence: 1,
      tool_id: 'tool-2',
      tool_name: 'web_search',
      display_name: 'Web Search',
      state: 'running',
      timestamp: '2026-12-26T00:00:01.000Z',
    });
    state = applyAgentEvent(state, {
      type: 'tool',
      event_id: 'evt_t2',
      sequence: 2,
      tool_id: 'tool-2',
      tool_name: 'web_search',
      display_name: 'Web Search',
      state: 'failed',
      timestamp: '2026-12-26T00:00:02.000Z',
    });
    expect(state.failedTools).toHaveLength(1);
    expect(state.activeTools).toHaveLength(0);

    // Terminal run error settles any active tool so it never spins forever.
    state = applyAgentEvent(state, {
      type: 'tool',
      event_id: 'evt_t3',
      sequence: 3,
      tool_id: 'tool-3',
      tool_name: 'compare_products',
      display_name: 'Product Comparison',
      state: 'running',
      timestamp: '2026-12-26T00:00:02.500Z',
      runId: 'r1',
    } as never);
    state = applyAgentEvent(state, {
      type: 'error',
      event_id: 'evt_err',
      runId: 'r1',
      sequence: 4,
      code: 'AGENT_EXECUTION_ERROR',
      message: 'The operation could not be completed.',
      timestamp: '2026-12-26T00:00:03.000Z',
    });
    expect(state.lifecycle).toBe('FAILED');
    expect(state.isAgentRunning).toBe(false);
    expect(state.activeTools).toHaveLength(0);
    expect(state.errorMessage).toContain('could not be completed');

    const reconnecting = markReconnecting(beginAgentRequest(createAgentActivityState('conv-2')));
    expect(reconnecting.lifecycle).toBe('RECONNECTING');
    expect(reconnecting.connectionState).toBe('reconnecting');
    expect(reconnecting.reconnectAttempt).toBe(1);
    const interrupted = markInterrupted(reconnecting, 'Connection lost');
    expect(interrupted.lifecycle).toBe('INTERRUPTED');
    expect(interrupted.errorMessage).toBe('Connection lost');
    expect(interrupted.activeTools).toHaveLength(0);

    let legacy = beginAgentRequest(createAgentActivityState('conv-3'));
    legacy = applyAgentEvent(legacy, {
      type: 'assistant_delta',
      delta: 'Hi',
      runId: 'r1',
    });
    expect(legacy.lifecycle).toBe('CONTENT_STREAMING');
    legacy = applyAgentEvent(legacy, {
      type: 'run_cancelled',
      runId: 'r1',
      reason: 'stopped',
      timestamp: '2026-12-26T00:00:09.000Z',
    });
    expect(legacy.lifecycle).toBe('CANCELLED');
    expect(legacy.isCancelled).toBe(true);

    state = applyAgentEvent(createAgentActivityState('conv-4'), {
      type: 'content',
      event_id: 'evt_c1',
      delta: 'Modern answer',
    });
    state = applyAgentEvent(state, {
      type: 'assistant_delta',
      delta: 'duplicate legacy delta',
    });
    expect(state.sawContentEvents).toBe(true);
  });

  it('keeps simple conversations from creating a completed activity drawer', () => {
    let state = beginAgentRequest(createAgentActivityState('conv-simple'));
    state = applyAgentEvent(state, {
      type: 'status',
      event_id: 's1',
      sequence: 1,
      phase: 'model',
      state: 'running',
      text: 'Generating response...',
      timestamp: '2026-12-26T00:00:01.000Z',
    });
    state = applyAgentEvent(state, {
      type: 'status',
      event_id: 's2',
      sequence: 2,
      phase: 'respond',
      state: 'running',
      text: 'Writing your response...',
      timestamp: '2026-12-26T00:00:02.000Z',
    });
    state = applyAgentEvent(state, {
      type: 'done',
      event_id: 's3',
      sequence: 3,
      message_id: 'm1',
      timestamp: '2026-12-26T00:00:02.400Z',
    });
    expect(state.lifecycle).toBe('COMPLETED');
    expect(shouldShowCompletedActivity(state)).toBe(false);
    expect(activityItemsForDisplay(state).some((item) => item.kind === 'tool')).toBe(false);
  });

  it('settles running narration when reconstructing persisted history without a done event', () => {
    let state = createAgentActivityState('conv-persisted');
    state = applyAgentEvent(state, {
      type: 'tool',
      event_id: 'p-t1',
      sequence: 1,
      tool_id: 'tool-p',
      operation_id: 'tool-p',
      tool_name: 'evidence',
      display_name: 'Evidence Retrieval',
      phase: 'retrieve',
      text: 'Reading collected reviews...',
      state: 'completed',
      timestamp: '2026-12-26T00:00:01.000Z',
    });
    state = applyAgentEvent(state, {
      type: 'status',
      event_id: 'p-s1',
      sequence: 2,
      phase: 'respond',
      state: 'running',
      text: 'Writing your response...',
      timestamp: '2026-12-26T00:00:02.000Z',
    });
    const settled = settlePersistedActivity(state);
    expect(settled.lifecycle).toBe('COMPLETED');
    expect(settled.isAgentRunning).toBe(false);
    expect(settled.statusHistory.every((item) => item.state === 'completed')).toBe(true);
    expect(
      activityItemsForDisplay(settled).some((item) => item.text === 'Writing your response...'),
    ).toBe(false);
  });

  it('merges display items, detects complexity, and formats duration', () => {
    let state = createAgentActivityState('conv-1');
    state = applyAgentEvent(state, {
      type: 'status',
      event_id: 's1',
      sequence: 1,
      phase: 'search',
      state: 'running',
      text: 'Searching the web...',
      toolCallId: 'tool-1',
    });
    state = applyAgentEvent(state, {
      type: 'tool',
      event_id: 't1',
      sequence: 2,
      tool_id: 'tool-1',
      tool_name: 'web_search',
      display_name: 'Web Search',
      phase: 'search',
      text: 'Web search complete',
      state: 'completed',
    });
    const items = activityItemsForDisplay(state);
    expect(items.filter((item) => item.kind === 'tool')).toHaveLength(1);
    expect(items.some((item) => item.toolId === 'tool-1' && item.kind === 'status')).toBe(false);
    expect(shouldShowCompletedActivity(state)).toBe(true);
    const complex = setActivityDisplayMode(setActivityExpanded(state, true), 'timeline');
    expect(complex.activityDisplayMode).toBe('timeline');
    expect(complex.expanded).toBe(true);
    expect(formatActivityDuration('2026-12-26T00:00:00.000Z', '2026-12-26T00:00:08.400Z')).toBe(
      '8.4s',
    );
  });
});
