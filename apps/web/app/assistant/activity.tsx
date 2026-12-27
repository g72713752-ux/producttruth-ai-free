'use client';

import React, { createContext, useContext, useEffect, useState } from 'react';
import { AlertTriangle, Check, ChevronDown, ChevronRight, Sparkles } from 'lucide-react';
import {
  activityItemsForDisplay,
  applyAgentEvent,
  createAgentActivityState,
  formatActivityDuration,
  formatAgentProgress,
  isComplexAgentActivity,
  settlePersistedActivity,
  shouldShowCompletedActivity,
  type AgentActivityItem,
  type AgentActivityState,
} from '@/lib/agent-activity';

const AgentActivityContext = createContext<AgentActivityState | null>(null);

export function AgentActivityProvider({
  state,
  children,
}: {
  state: AgentActivityState;
  children: React.ReactNode;
}) {
  return <AgentActivityContext.Provider value={state}>{children}</AgentActivityContext.Provider>;
}

export function useAgentActivityState(): AgentActivityState {
  const value = useContext(AgentActivityContext);
  if (!value) throw new Error('useAgentActivityState must be used inside AgentActivityProvider');
  return value;
}

export function AgentStatusIcon({
  state,
  phase,
}: {
  state: AgentActivityItem['state'];
  phase?: string;
}) {
  if (state === 'completed') {
    return (
      <span className="agent-icon agent-icon-done" aria-hidden>
        <Check size={14} />
      </span>
    );
  }
  if (state === 'failed' || state === 'cancelled') {
    return (
      <span className="agent-icon agent-icon-error" aria-hidden>
        <AlertTriangle size={14} />
      </span>
    );
  }
  if (state === 'pending') {
    return (
      <span className="agent-icon agent-icon-pending" aria-hidden>
        <span />
      </span>
    );
  }
  return (
    <span className="agent-icon agent-icon-running" data-phase={phase ?? 'execute'} aria-hidden>
      <Sparkles size={14} />
    </span>
  );
}

export function AgentExecutionTimer({
  startedAt,
  completedAt,
  running,
}: {
  startedAt: string | null;
  completedAt?: string | null;
  running: boolean;
}) {
  const [, tick] = useState(0);
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => tick((value) => value + 1), 100);
    return () => clearInterval(timer);
  }, [running]);
  const duration = formatActivityDuration(startedAt, completedAt);
  return (
    <span
      className="agent-execution-timer"
      aria-label={running ? `Running for ${duration}` : `Completed in ${duration}`}
    >
      {running ? duration : `Completed in ${duration}`}
    </span>
  );
}

export function AgentActivityItem({
  item,
  current,
}: {
  item: AgentActivityItem;
  current?: boolean;
}) {
  const active = item.state === 'running';
  return (
    <li
      className="agent-activity-item"
      data-state={item.state}
      data-current={current ? 'true' : 'false'}
    >
      <AgentStatusIcon state={item.state} phase={item.phase} />
      <span className={`agent-activity-text${active ? ' agent-narration-active' : ''}`}>
        {item.text}
      </span>
      {item.progress && (
        <span className="agent-activity-progress">{formatAgentProgress(item.progress)}</span>
      )}
      {typeof item.durationMs === 'number' && item.durationMs > 0 && (
        <span className="agent-activity-duration">{(item.durationMs / 1000).toFixed(1)}s</span>
      )}
    </li>
  );
}

export function AgentStatusPill({
  state,
  onToggle,
  onCancel,
}: {
  state: AgentActivityState;
  onToggle?: () => void;
  onCancel?: () => void;
}) {
  const baseText =
    state.activeStatus ??
    (state.lifecycle === 'RECONNECTING'
      ? 'Reconnecting...'
      : state.lifecycle === 'REQUEST_RECEIVED'
        ? 'Connecting...'
        : state.lifecycle === 'CANCELLED'
          ? 'Stopped'
          : state.lifecycle === 'FAILED' || state.lifecycle === 'INTERRUPTED'
            ? 'Unable to complete'
            : 'Waiting for activity...');
  const text =
    state.activeStatus && state.activeProgress
      ? `${state.activeStatus} · ${formatAgentProgress(state.activeProgress)}`
      : baseText;
  const activeState = state.activeStatus
    ? (state.activeStatusState ?? (state.isAgentRunning ? 'running' : null))
    : null;
  const glowing = activeState === 'running' && state.isAgentRunning;
  const iconState =
    activeState === 'completed'
      ? 'completed'
      : activeState === 'failed'
        ? 'failed'
        : activeState === 'cancelled'
          ? 'cancelled'
          : activeState === 'pending'
            ? 'pending'
            : 'running';
  const canToggle = activityItemsForDisplay(state).length > 0;
  const content = (
    <>
      <AgentStatusIcon state={iconState} phase={state.currentPhase ?? undefined} />
      <span key={text} className={`agent-status-text${glowing ? ' agent-narration-active' : ''}`}>
        {text}
      </span>
      <AgentExecutionTimer startedAt={state.executionStartedAt} running={state.isAgentRunning} />
      {canToggle && (
        <ChevronDown
          size={14}
          className="agent-status-chevron"
          data-open={state.expanded ? 'true' : 'false'}
          aria-hidden
        />
      )}
    </>
  );
  return (
    <div className="agent-status-pill-wrap">
      {canToggle && onToggle ? (
        <button
          type="button"
          className="agent-status-pill"
          data-running="true"
          aria-expanded={state.expanded}
          aria-controls="agent-activity-panel"
          onClick={onToggle}
        >
          {content}
        </button>
      ) : (
        <div className="agent-status-pill" data-running="true" role="status" aria-live="polite">
          {content}
        </div>
      )}
      {state.isAgentRunning && onCancel && (
        <button type="button" className="agent-cancel-btn" onClick={onCancel} title="Stop agent">
          Stop
        </button>
      )}
    </div>
  );
}

function ActivityList({
  state,
  timeline = false,
}: {
  state: AgentActivityState;
  timeline?: boolean;
}) {
  const items = activityItemsForDisplay(state);
  const latestRunning = [...items].reverse().find((item) => item.state === 'running')?.id;
  if (items.length === 0) {
    return (
      <p className="agent-activity-empty">
        {state.isAgentRunning ? 'Waiting for the first operation…' : 'No activity recorded.'}
      </p>
    );
  }
  return (
    <ol className={timeline ? 'agent-timeline-list' : 'agent-drawer-list'}>
      {items.map((item) => (
        <AgentActivityItem key={item.id} item={item} current={item.id === latestRunning} />
      ))}
    </ol>
  );
}

export function AgentActivityDrawer({
  state,
  onToggle,
  onCancel,
  onSetMode,
}: {
  state: AgentActivityState;
  onToggle?: () => void;
  onCancel?: () => void;
  onSetMode?: (mode: 'pill' | 'drawer' | 'timeline') => void;
}) {
  const running = state.isAgentRunning;
  const currentLabel = state.activeStatus
    ? state.activeProgress
      ? `${state.activeStatus} · ${formatAgentProgress(state.activeProgress)}`
      : state.activeStatus
    : 'EMPIRIC activity';
  const activeTitleState = state.activeStatusState ?? (running ? 'running' : null);
  const title = running
    ? currentLabel
    : state.lifecycle === 'CANCELLED'
      ? 'EMPIRIC stopped'
      : state.lifecycle === 'FAILED' || state.lifecycle === 'INTERRUPTED'
        ? 'EMPIRIC could not complete the request'
        : 'EMPIRIC activity';
  const count = activityItemsForDisplay(state).length;
  return (
    <details
      id="agent-activity-panel"
      className="activity agent-activity-drawer"
      {...(onToggle
        ? {
            open: state.expanded,
            onToggle: (event: React.SyntheticEvent<HTMLDetailsElement>) => {
              const open = event.currentTarget.open;
              if (open !== state.expanded) onToggle();
            },
          }
        : {})}
    >
      <summary>
        <span className="agent-drawer-title">
          {running ? (
            activeTitleState === 'completed' || activeTitleState === 'failed' ? (
              <AgentStatusIcon state={activeTitleState} />
            ) : (
              <span className="agent-icon agent-icon-running" aria-hidden>
                <Sparkles size={14} />
              </span>
            )
          ) : (
            <AgentStatusIcon
              state={
                state.lifecycle === 'FAILED' || state.lifecycle === 'INTERRUPTED'
                  ? 'failed'
                  : state.lifecycle === 'CANCELLED'
                    ? 'cancelled'
                    : 'completed'
              }
            />
          )}
          <span
            className={
              running && state.activeStatus && activeTitleState === 'running'
                ? 'agent-narration-active'
                : undefined
            }
          >
            {title}
          </span>
        </span>
        <span className="agent-drawer-meta">
          <AgentExecutionTimer
            startedAt={state.executionStartedAt}
            completedAt={state.executionCompletedAt}
            running={running}
          />
          <span className="agent-step-count">
            {count} step{count === 1 ? '' : 's'}
          </span>
          <ChevronDown size={14} />
        </span>
      </summary>
      <div className="agent-drawer-body">
        {state.errorMessage && (
          <p className="agent-activity-error" role="alert">
            {state.errorMessage}
          </p>
        )}
        <ActivityList state={state} />
        <div className="agent-drawer-actions">
          {running && onCancel && (
            <button
              type="button"
              className="agent-cancel-btn"
              title="Stop agent"
              onClick={onCancel}
            >
              Stop
            </button>
          )}
          {onSetMode && isComplexAgentActivity(state) && (
            <button
              type="button"
              className="agent-mode-toggle"
              onClick={() => onSetMode('timeline')}
            >
              <ChevronRight size={13} /> Timeline view
            </button>
          )}
        </div>
      </div>
    </details>
  );
}

export function AgentActivityTimeline({
  state,
  onCancel,
  onSetMode,
}: {
  state: AgentActivityState;
  onCancel?: () => void;
  onSetMode?: (mode: 'pill' | 'drawer' | 'timeline') => void;
}) {
  const running = state.isAgentRunning;
  return (
    <section
      id="agent-activity-panel"
      className="activity agent-activity-timeline"
      aria-label="Agent activity"
      aria-live="polite"
    >
      <header className="agent-timeline-header">
        <div>
          <p className="agent-timeline-eyebrow">EMPIRIC AGENT ACTIVITY</p>
          <p className="agent-timeline-current" role="status">
            <AgentStatusIcon
              state={
                running
                  ? state.activeStatus
                    ? (state.activeStatusState ?? 'running')
                    : 'running'
                  : state.lifecycle === 'CANCELLED'
                    ? 'cancelled'
                    : state.lifecycle === 'FAILED' || state.lifecycle === 'INTERRUPTED'
                      ? 'failed'
                      : 'completed'
              }
              phase={state.currentPhase ?? undefined}
            />
            <span
              key={state.activeStatus ?? state.lifecycle}
              className={`agent-status-text${running && state.activeStatus && (state.activeStatusState ?? 'running') === 'running' ? ' agent-narration-active' : ''}`}
            >
              {state.activeStatus
                ? state.activeProgress
                  ? `${state.activeStatus} · ${formatAgentProgress(state.activeProgress)}`
                  : state.activeStatus
                : running
                  ? 'Waiting for activity...'
                  : state.lifecycle === 'CANCELLED'
                    ? 'Stopped'
                    : state.lifecycle === 'FAILED' || state.lifecycle === 'INTERRUPTED'
                      ? 'Unable to complete'
                      : 'Completed'}
            </span>
          </p>
        </div>
        <div className="agent-timeline-meta">
          <AgentExecutionTimer
            startedAt={state.executionStartedAt}
            completedAt={state.executionCompletedAt}
            running={running}
          />
          {onSetMode && (
            <button type="button" className="agent-mode-toggle" onClick={() => onSetMode('drawer')}>
              <ChevronRight size={13} /> Compact
            </button>
          )}
        </div>
      </header>
      <ActivityList state={state} timeline />
      {state.errorMessage && (
        <p className="agent-activity-error" role="alert">
          {state.errorMessage}
        </p>
      )}
      {running && onCancel && (
        <button type="button" className="agent-cancel-btn" title="Stop agent" onClick={onCancel}>
          Stop
        </button>
      )}
    </section>
  );
}

export function AgentActivityPanel({
  state,
  onToggle,
  onCancel,
  onSetMode,
}: {
  state: AgentActivityState;
  onToggle?: () => void;
  onCancel?: () => void;
  onSetMode?: (mode: 'pill' | 'drawer' | 'timeline') => void;
}) {
  if (state.lifecycle === 'IDLE') return null;
  const running = state.isAgentRunning;

  if (state.activityDisplayMode === 'timeline' && (running || isComplexAgentActivity(state))) {
    return <AgentActivityTimeline state={state} onCancel={onCancel} onSetMode={onSetMode} />;
  }

  if (running) {
    return (
      <div className="agent-status-region">
        <AgentStatusPill state={state} onToggle={onToggle} onCancel={onCancel} />
        {state.expanded && (
          <AgentActivityDrawer
            state={state}
            onToggle={onToggle}
            onCancel={onCancel}
            onSetMode={onSetMode}
          />
        )}
      </div>
    );
  }

  const showCompleted = shouldShowCompletedActivity(state);
  if (!showCompleted) {
    return (
      <div
        className="agent-status-completed"
        role="status"
        aria-live="polite"
        data-state={state.lifecycle.toLowerCase()}
      >
        <AgentStatusIcon
          state={
            state.lifecycle === 'FAILED' || state.lifecycle === 'INTERRUPTED'
              ? 'failed'
              : state.lifecycle === 'CANCELLED'
                ? 'cancelled'
                : 'completed'
          }
        />
        <span>
          {state.lifecycle === 'CANCELLED'
            ? 'Stopped'
            : state.lifecycle === 'FAILED' || state.lifecycle === 'INTERRUPTED'
              ? 'Unable to complete'
              : 'Completed'}
        </span>
        <AgentExecutionTimer
          startedAt={state.executionStartedAt}
          completedAt={state.executionCompletedAt}
          running={false}
        />
      </div>
    );
  }

  return (
    <AgentActivityDrawer
      state={state}
      onToggle={onToggle}
      onCancel={onCancel}
      onSetMode={onSetMode}
    />
  );
}

export function activityStateFromEvents(
  events: unknown[],
  messageId: string,
  completedAt?: string | null,
): AgentActivityState | null {
  if (!Array.isArray(events) || events.length === 0) return null;
  let state = createAgentActivityState();
  let applied = false;
  let latestEventTimestamp: string | null = null;
  for (const event of events) {
    if (!event || typeof event !== 'object') continue;
    const timestamp = (event as { timestamp?: unknown }).timestamp;
    if (typeof timestamp === 'string' && !Number.isNaN(Date.parse(timestamp))) {
      if (!latestEventTimestamp || Date.parse(timestamp) > Date.parse(latestEventTimestamp)) {
        latestEventTimestamp = timestamp;
      }
    }
    const next = applyAgentEvent(state, event);
    if (next !== state) {
      applied = true;
      state = next;
    }
  }
  if (!applied) return null;
  const resolvedCompletedAt =
    state.executionCompletedAt ??
    (completedAt && !Number.isNaN(Date.parse(completedAt)) ? completedAt : null) ??
    latestEventTimestamp ??
    state.executionStartedAt ??
    new Date().toISOString();
  return settlePersistedActivity(
    {
      ...state,
      expanded: false,
      executionCompletedAt: resolvedCompletedAt,
      activeStatus: state.lifecycle === 'CANCELLED' ? 'Stopped' : null,
      conversationId: state.conversationId ?? messageId,
    },
    resolvedCompletedAt,
  );
}

export function activityStateFromLegacyTrace(
  trace: string[],
  messageId: string,
): AgentActivityState | null {
  if (!trace.length) return null;
  const now = new Date().toISOString();
  const items: AgentActivityItem[] = trace.map((text, index) => ({
    id: `${messageId}-trace-${index}`,
    kind: 'status',
    phase: 'execute',
    state: 'completed',
    text,
    timestamp: now,
    sequence: index + 1,
  }));
  const base = createAgentActivityState(null);
  return {
    ...base,
    activeStatus: null,
    statusHistory: items,
    activeTools: [],
    completedTools: [],
    failedTools: [],
    currentPhase: null,
    isAgentRunning: false,
    isStreamingResponse: false,
    isCancelled: false,
    executionStartedAt: null,
    executionCompletedAt: null,
    activityDisplayMode: 'drawer',
    lifecycle: 'COMPLETED',
    runId: null,
    conversationId: null,
    lastEventId: null,
    lastSequence: 0,
    seenEventIds: [],
    sawContentEvents: false,
    expanded: false,
    errorMessage: null,
    reconnectAttempt: 0,
  };
}
