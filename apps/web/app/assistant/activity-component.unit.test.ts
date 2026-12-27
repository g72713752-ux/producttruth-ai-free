import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  activityStateFromEvents,
  AgentActivityDrawer,
  AgentActivityPanel,
  AgentActivityTimeline,
  AgentStatusPill,
} from './activity';
import {
  beginAgentRequest,
  createAgentActivityState,
  formatActivityDuration,
  setActivityExpanded,
  type AgentActivityState,
} from '@/lib/agent-activity';

function withRunningTool(): AgentActivityState {
  let state = beginAgentRequest(createAgentActivityState('conv-1'), 'conv-1');
  state = {
    ...state,
    activeStatus: 'Extracting customer reviews...',
    activeProgress: { current: 240, total: 1000, unit: 'reviews' },
    activeOperationId: 'tool-1',
    currentPhase: 'retrieve',
    lifecycle: 'TOOL_EXECUTION',
    activeTools: [
      {
        id: 'tool-1',
        kind: 'tool',
        toolId: 'tool-1',
        toolName: 'review_extractor',
        displayName: 'Review Extraction',
        phase: 'retrieve',
        state: 'running',
        text: 'Extracting customer reviews...',
        progress: { current: 240, total: 1000, unit: 'reviews' },
        timestamp: '2026-12-26T00:00:01.000Z',
        sequence: 1,
      },
    ],
    statusHistory: [
      {
        id: 'status-1',
        kind: 'status',
        phase: 'retrieve',
        state: 'running',
        text: 'Extracting customer reviews...',
        progress: { current: 240, total: 1000, unit: 'reviews' },
        timestamp: '2026-12-26T00:00:01.000Z',
        sequence: 1,
        toolId: 'tool-1',
      },
    ],
    activeOperation: null,
    operationStatus: 'running',
    connectionState: 'connected',
  };
  return state;
}

describe('Agent activity UI components', () => {
  it('renders the single-line glowing status pill with real text, progress and cancel control', () => {
    const html = renderToStaticMarkup(
      React.createElement(AgentStatusPill, {
        state: withRunningTool(),
        onToggle: () => undefined,
        onCancel: () => undefined,
      }),
    );
    expect(html).toContain('agent-status-pill');
    expect(html).toContain('agent-narration-active');
    expect(html).toContain('Extracting customer reviews...');
    expect(html).toContain('240 of 1,000 reviews');
    expect(html).toContain('Stop');
    expect(html).toContain('aria-expanded="false"');
  });

  it('renders the collapsible drawer with completed and failed activities', () => {
    const state: AgentActivityState = {
      ...createAgentActivityState('conv-2'),
      expanded: true,
      lifecycle: 'COMPLETED',
      executionStartedAt: '2026-12-26T00:00:00.000Z',
      executionCompletedAt: '2026-12-26T00:00:08.400Z',
      statusHistory: [
        {
          id: 's1',
          kind: 'status',
          phase: 'model',
          state: 'completed',
          text: 'Generating response',
          timestamp: '2026-12-26T00:00:01.000Z',
          sequence: 1,
        },
      ],
      completedTools: [
        {
          id: 't1',
          kind: 'tool',
          toolId: 't1',
          toolName: 'web_search',
          displayName: 'Web Search',
          phase: 'search',
          state: 'completed',
          text: 'Web search complete',
          timestamp: '2026-12-26T00:00:02.000Z',
          sequence: 2,
          durationMs: 1200,
        },
      ],
      failedTools: [
        {
          id: 't2',
          kind: 'tool',
          toolId: 't2',
          toolName: 'browser_exec',
          displayName: 'Web Browsing',
          phase: 'read',
          state: 'failed',
          text: 'Web browsing failed',
          timestamp: '2026-12-26T00:00:03.000Z',
          sequence: 3,
        },
      ],
      activeTools: [],
    };
    const html = renderToStaticMarkup(
      React.createElement(AgentActivityDrawer, {
        state,
        onToggle: () => undefined,
        onCancel: () => undefined,
      }),
    );
    expect(html).toContain('class="activity agent-activity-drawer"');
    expect(html).toContain('EMPIRIC activity');
    expect(html).toContain('Completed in 8.4s');
    expect(html).toContain('Web search complete');
    expect(html).toContain('Web browsing failed');
    expect(html).toContain('agent-icon-error');
    expect(html).toContain('open=""');
    expect(html).not.toContain('agent-narration-active');
  });

  it('renders the timeline stepper with glowing active narration for complex research activity', () => {
    const state = setActivityExpanded(
      {
        ...withRunningTool(),
        activityDisplayMode: 'timeline',
        activeStatus: 'Comparing available products...',
        activeProgress: null,
        currentPhase: 'compare',
      },
      true,
    );
    const html = renderToStaticMarkup(
      React.createElement(AgentActivityTimeline, {
        state,
        onCancel: () => undefined,
        onSetMode: () => undefined,
      }),
    );
    expect(html).toContain('agent-activity-timeline');
    expect(html).toContain('EMPIRIC AGENT ACTIVITY');
    expect(html).toContain('Comparing available products...');
    expect(html).toContain('agent-narration-active');
    expect(html).toContain('title="Stop agent"');
    expect(html).toContain('Stop');
  });

  it('renders an expanded running drawer with a glowing current operation', () => {
    const state = setActivityExpanded({ ...withRunningTool(), expanded: true }, true);
    const html = renderToStaticMarkup(
      React.createElement(AgentActivityDrawer, {
        state,
        onToggle: () => undefined,
        onCancel: () => undefined,
        onSetMode: () => undefined,
      }),
    );
    expect(html).toContain('agent-narration-active');
    expect(html).toContain('Extracting customer reviews...');
    expect(html).toContain('240 of 1,000 reviews');
    expect(html).toContain('Timeline view');
  });

  it('reconstructs persisted activity duration from real event timestamps without adding days', () => {
    const persisted = activityStateFromEvents(
      [
        {
          type: 'status',
          event_id: 'p1',
          phase: 'model',
          state: 'running',
          text: 'Generating response...',
          timestamp: '2026-12-26T15:03:43.000Z',
          sequence: 1,
        },
        {
          type: 'tool',
          event_id: 'p2',
          operation_id: 'op-1',
          tool_id: 'op-1',
          tool_name: 'analyze_product',
          display_name: 'Product Analysis',
          phase: 'analyze',
          state: 'failed',
          text: 'Product analysis failed',
          timestamp: '2026-12-26T15:11:27.000Z',
          sequence: 2,
        },
        {
          type: 'status',
          event_id: 'p3',
          phase: 'respond',
          state: 'running',
          text: 'Writing your response...',
          timestamp: '2026-12-26T15:12:17.000Z',
          sequence: 3,
        },
      ],
      'msg-persisted',
    )!;
    expect(persisted.executionCompletedAt).toBe('2026-12-26T15:12:17.000Z');
    expect(
      formatActivityDuration(persisted.executionStartedAt, persisted.executionCompletedAt),
    ).toBe('8m 34s');

    const withExplicitCompletion = activityStateFromEvents(
      [
        {
          type: 'status',
          event_id: 'e1',
          phase: 'model',
          state: 'running',
          text: 'Generating response...',
          timestamp: '2026-12-26T15:03:43.000Z',
          sequence: 1,
        },
      ],
      'msg-explicit',
      '2026-12-26T15:04:00.000Z',
    )!;
    expect(withExplicitCompletion.executionCompletedAt).toBe('2026-12-26T15:04:00.000Z');
  });

  it('hides completed activity history for simple fast conversations without tools', () => {
    const simple = activityStateFromEvents(
      [
        {
          type: 'status',
          event_id: 's1',
          phase: 'model',
          state: 'running',
          text: 'Generating response...',
          sequence: 1,
        },
        {
          type: 'status',
          event_id: 's2',
          phase: 'respond',
          state: 'running',
          text: 'Writing your response...',
          sequence: 2,
        },
        { type: 'done', event_id: 'd1', message_id: 'm1', sequence: 3 },
      ],
      'm1',
    );
    const html = renderToStaticMarkup(React.createElement(AgentActivityPanel, { state: simple! }));
    expect(html).not.toContain('class="activity');
    expect(html).toContain('agent-status-completed');
    expect(html).toContain('Completed');
  });
});
