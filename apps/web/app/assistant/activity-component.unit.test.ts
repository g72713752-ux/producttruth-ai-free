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
  setActivityExpanded,
  type AgentActivityState,
} from '@/lib/agent-activity';

function withRunningTool(): AgentActivityState {
  let state = beginAgentRequest(createAgentActivityState('conv-1'), 'conv-1');
  state = {
    ...state,
    activeStatus: 'Searching the web...',
    currentPhase: 'search',
    lifecycle: 'TOOL_EXECUTION',
    activeTools: [
      {
        id: 'tool-1',
        kind: 'tool',
        toolId: 'tool-1',
        toolName: 'web_search',
        displayName: 'Web Search',
        phase: 'search',
        state: 'running',
        text: 'Web Search...',
        timestamp: '2026-12-26T00:00:01.000Z',
        sequence: 1,
      },
    ],
    statusHistory: [
      ...state.statusHistory,
      {
        id: 'status-1',
        kind: 'status',
        phase: 'search',
        state: 'running',
        text: 'Searching the web...',
        timestamp: '2026-12-26T00:00:01.000Z',
        sequence: 1,
        toolId: 'tool-1',
      },
    ],
  };
  return state;
}

describe('Agent activity UI components', () => {
  it('renders the single-line status pill with current text and cancel control', () => {
    const html = renderToStaticMarkup(
      React.createElement(AgentStatusPill, {
        state: withRunningTool(),
        onToggle: () => undefined,
        onCancel: () => undefined,
      }),
    );
    expect(html).toContain('agent-status-pill');
    expect(html).toContain('Searching the web...');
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
          phase: 'understand',
          state: 'completed',
          text: 'Understanding your request...',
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
          text: 'Web Search completed',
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
          text: 'Web Browsing failed',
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
    expect(html).toContain('Web Search completed');
    expect(html).toContain('Web Browsing failed');
    expect(html).toContain('agent-icon-error');
    expect(html).toContain('open=""');
  });

  it('renders the timeline stepper for complex research activity', () => {
    const state = setActivityExpanded(
      {
        ...withRunningTool(),
        activityDisplayMode: 'timeline',
        activeStatus: 'Comparing products...',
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
    expect(html).toContain('Comparing products...');
    expect(html).toContain('Stop generation');
  });

  it('hides completed activity history for simple fast conversations without tools', () => {
    const simple = activityStateFromEvents(
      [
        {
          type: 'status',
          event_id: 's1',
          phase: 'understand',
          state: 'running',
          text: 'Understanding your request...',
          sequence: 1,
        },
        {
          type: 'status',
          event_id: 's2',
          phase: 'respond',
          state: 'running',
          text: 'Preparing your final answer...',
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
