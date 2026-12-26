import { describe, expect, it } from 'vitest';
import {
  activityItemsForDisplay,
  applyAgentEvent,
  beginAgentRequest,
  createAgentActivityState,
  formatActivityDuration,
  markInterrupted,
  markReconnecting,
  setActivityDisplayMode,
  setActivityExpanded,
  shouldShowCompletedActivity,
} from './agent-activity';

describe('agent activity state manager', () => {
  it('starts a request with a real request-received state and resets cleanly', () => {
    const initial = beginAgentRequest(createAgentActivityState(), 'conv-1');
    expect(initial).toMatchObject({
      lifecycle: 'REQUEST_RECEIVED',
      isAgentRunning: true,
      currentPhase: 'understand',
      activeStatus: 'Understanding your request...',
      conversationId: 'conv-1',
    });
    expect(initial.executionStartedAt).toBeTruthy();
    expect(initial.statusHistory).toHaveLength(1);
  });

  it('tracks status, tool start/completion, content streaming, and completion', () => {
    let state = beginAgentRequest(createAgentActivityState(), 'conv-1');
    state = applyAgentEvent(state, {
      type: 'status',
      event_id: 'evt_1',
      sequence: 1,
      state: 'running',
      phase: 'plan',
      text: 'Planning the best approach...',
      timestamp: '2026-12-26T00:00:01.000Z',
    });
    expect(state.currentPhase).toBe('plan');
    expect(state.activeStatus).toBe('Planning the best approach...');

    state = applyAgentEvent(state, {
      type: 'status',
      event_id: 'evt_2',
      sequence: 2,
      state: 'running',
      phase: 'search',
      text: 'Searching the web...',
      timestamp: '2026-12-26T00:00:02.000Z',
    });
    state = applyAgentEvent(state, {
      type: 'tool',
      event_id: 'evt_3',
      sequence: 3,
      tool_id: 'tool-1',
      tool_name: 'web_search',
      display_name: 'Web Search',
      state: 'running',
      timestamp: '2026-12-26T00:00:03.000Z',
    });
    expect(state.lifecycle).toBe('TOOL_EXECUTION');
    expect(state.activeTools).toHaveLength(1);
    expect(state.activeTools[0]?.displayName).toBe('Web Search');

    state = applyAgentEvent(state, {
      type: 'tool',
      event_id: 'evt_4',
      sequence: 4,
      tool_id: 'tool-1',
      tool_name: 'web_search',
      display_name: 'Web Search',
      state: 'completed',
      duration_ms: 1200,
      timestamp: '2026-12-26T00:00:04.000Z',
    });
    expect(state.activeTools).toHaveLength(0);
    expect(state.completedTools).toHaveLength(1);
    expect(state.completedTools[0]?.durationMs).toBe(1200);
    expect(state.lifecycle).toBe('TOOL_COMPLETED');

    state = applyAgentEvent(state, {
      type: 'content',
      event_id: 'evt_5',
      sequence: 5,
      delta: 'Hello',
      timestamp: '2026-12-26T00:00:05.000Z',
    });
    expect(state.sawContentEvents).toBe(true);
    expect(state.isStreamingResponse).toBe(true);
    expect(state.lifecycle).toBe('CONTENT_STREAMING');

    state = applyAgentEvent(state, {
      type: 'done',
      event_id: 'evt_6',
      sequence: 6,
      message_id: 'msg-1',
      timestamp: '2026-12-26T00:00:08.400Z',
    });
    expect(state.lifecycle).toBe('COMPLETED');
    expect(state.isAgentRunning).toBe(false);
    expect(state.isStreamingResponse).toBe(false);
    expect(state.executionCompletedAt).toBe('2026-12-26T00:00:08.400Z');
  });

  it('handles new-protocol cancelled and failed status events as terminal states', () => {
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
      text: 'Operation failed',
      timestamp: '2026-12-26T00:00:01.000Z',
    });
    expect(failed.lifecycle).toBe('FAILED');
    expect(failed.isAgentRunning).toBe(false);
    expect(failed.errorMessage).toContain('Operation failed');
  });

  it('deduplicates repeated event IDs and ignores stale/out-of-order updates', () => {
    let state = createAgentActivityState('conv-1');
    state = applyAgentEvent(state, {
      type: 'status',
      event_id: 'evt_1',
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
      sequence: 1,
      state: 'running',
      phase: 'plan',
      text: 'Planning the best approach...',
      timestamp: '2026-12-26T00:00:01.000Z',
    });
    expect(state.activeStatus).toBe('Searching the web...');

    // Tool completion arrives before a delayed duplicate running event.
    state = applyAgentEvent(state, {
      type: 'tool',
      event_id: 'evt_tool_done',
      sequence: 4,
      tool_id: 'tool-1',
      tool_name: 'web_search',
      display_name: 'Web Search',
      state: 'completed',
      timestamp: '2026-12-26T00:00:04.000Z',
    });
    state = applyAgentEvent(state, {
      type: 'tool',
      event_id: 'evt_tool_start_late',
      sequence: 3,
      tool_id: 'tool-1',
      tool_name: 'web_search',
      display_name: 'Web Search',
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

    state = applyAgentEvent(state, {
      type: 'error',
      event_id: 'evt_err',
      code: 'AGENT_EXECUTION_ERROR',
      message: 'The operation could not be completed.',
      timestamp: '2026-12-26T00:00:03.000Z',
    });
    expect(state.lifecycle).toBe('FAILED');
    expect(state.isAgentRunning).toBe(false);
    expect(state.errorMessage).toContain('could not be completed');

    const reconnecting = markReconnecting(beginAgentRequest(createAgentActivityState('conv-2')));
    expect(reconnecting.lifecycle).toBe('RECONNECTING');
    expect(reconnecting.reconnectAttempt).toBe(1);
    const interrupted = markInterrupted(reconnecting, 'Connection lost');
    expect(interrupted.lifecycle).toBe('INTERRUPTED');
    expect(interrupted.errorMessage).toBe('Connection lost');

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
