export type AgentActivityLifecycle =
  | 'IDLE'
  | 'REQUEST_RECEIVED'
  | 'AGENT_RUNNING'
  | 'TOOL_EXECUTION'
  | 'TOOL_COMPLETED'
  | 'CONTENT_STREAMING'
  | 'COMPLETED'
  | 'CANCELLED'
  | 'FAILED'
  | 'INTERRUPTED'
  | 'RECONNECTING';

export type AgentActivityDisplayMode = 'pill' | 'drawer' | 'timeline';
export type AgentActivityItemKind = 'status' | 'tool';

export interface AgentActivityItem {
  id: string;
  kind: AgentActivityItemKind;
  eventId?: string;
  phase: string;
  state: 'pending' | 'running' | 'completed' | 'failed' | 'cancelled';
  text: string;
  timestamp: string;
  sequence?: number;
  toolId?: string;
  toolName?: string;
  displayName?: string;
  durationMs?: number;
}

export interface AgentActivityState {
  activeStatus: string | null;
  statusHistory: AgentActivityItem[];
  activeTools: AgentActivityItem[];
  completedTools: AgentActivityItem[];
  failedTools: AgentActivityItem[];
  currentPhase: string | null;
  isAgentRunning: boolean;
  isStreamingResponse: boolean;
  isCancelled: boolean;
  executionStartedAt: string | null;
  executionCompletedAt: string | null;
  activityDisplayMode: AgentActivityDisplayMode;
  lifecycle: AgentActivityLifecycle;
  runId: string | null;
  conversationId: string | null;
  lastEventId: string | null;
  lastSequence: number;
  seenEventIds: string[];
  sawContentEvents: boolean;
  expanded: boolean;
  errorMessage: string | null;
  reconnectAttempt: number;
}

export interface AgentStreamEnvelope {
  type: string;
  event_id?: string;
  runId?: string;
  conversationId?: string;
  state?: string;
  phase?: string;
  text?: string;
  timestamp?: string;
  sequence?: number;
  toolCallId?: string;
  tool_id?: string;
  tool_name?: string;
  toolName?: string;
  display_name?: string;
  duration_ms?: number;
  durationMs?: number;
  success?: boolean;
  summary?: string;
  delta?: string;
  replace?: boolean;
  message?: { id?: string } | string;
  message_id?: string;
  code?: string;
  error?: string;
  reason?: string;
  label?: string;
  statusCode?: number;
  name?: string;
}

const MAX_SEEN_EVENTS = 500;

export function createAgentActivityState(conversationId: string | null = null): AgentActivityState {
  return {
    activeStatus: null,
    statusHistory: [],
    activeTools: [],
    completedTools: [],
    failedTools: [],
    currentPhase: null,
    isAgentRunning: false,
    isStreamingResponse: false,
    isCancelled: false,
    executionStartedAt: null,
    executionCompletedAt: null,
    activityDisplayMode: 'pill',
    lifecycle: 'IDLE',
    runId: null,
    conversationId,
    lastEventId: null,
    lastSequence: 0,
    seenEventIds: [],
    sawContentEvents: false,
    expanded: false,
    errorMessage: null,
    reconnectAttempt: 0,
  };
}

export function beginAgentRequest(
  state: AgentActivityState,
  conversationId: string | null = null,
): AgentActivityState {
  const startedAt = new Date().toISOString();
  const initial: AgentActivityItem = {
    id: 'local-request-received',
    kind: 'status',
    phase: 'understand',
    state: 'running',
    text: 'Understanding your request...',
    timestamp: startedAt,
    sequence: 0,
  };
  return {
    ...createAgentActivityState(conversationId ?? state.conversationId),
    activeStatus: initial.text,
    statusHistory: [initial],
    currentPhase: 'understand',
    isAgentRunning: true,
    lifecycle: 'REQUEST_RECEIVED',
    executionStartedAt: startedAt,
  };
}

export function markReconnecting(state: AgentActivityState): AgentActivityState {
  if (
    state.lifecycle === 'COMPLETED' ||
    state.lifecycle === 'CANCELLED' ||
    state.lifecycle === 'FAILED'
  )
    return state;
  return {
    ...state,
    lifecycle: 'RECONNECTING',
    isAgentRunning: true,
    reconnectAttempt: state.reconnectAttempt + 1,
    activeStatus: 'Reconnecting...',
  };
}

export function markInterrupted(
  state: AgentActivityState,
  message = 'Connection interrupted. Please retry.',
): AgentActivityState {
  if (state.lifecycle === 'COMPLETED' || state.lifecycle === 'CANCELLED') return state;
  return {
    ...state,
    lifecycle: 'INTERRUPTED',
    isAgentRunning: false,
    isStreamingResponse: false,
    executionCompletedAt: state.executionCompletedAt ?? new Date().toISOString(),
    activeStatus: 'Stopped',
    errorMessage: message,
  };
}

export function setActivityDisplayMode(
  state: AgentActivityState,
  mode: AgentActivityDisplayMode,
): AgentActivityState {
  return { ...state, activityDisplayMode: mode };
}

export function setActivityExpanded(
  state: AgentActivityState,
  expanded: boolean,
): AgentActivityState {
  return { ...state, expanded };
}

function sanitizeDisplayText(value: unknown, fallback = 'Working on your request...'): string {
  if (typeof value !== 'string') return fallback;
  const cleaned = Array.from(value)
    .map((char) => {
      const code = char.charCodeAt(0);
      return code < 32 || code === 127 ? ' ' : char;
    })
    .join('')
    .replace(/https?:\/\/\S+/gi, '')
    .replace(/\b(?:sk|hf|ghp|github_pat)_[A-Za-z0-9_]+/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return fallback;
  return cleaned.length > 80 ? `${cleaned.slice(0, 79)}…` : cleaned;
}

function eventTimestamp(event: AgentStreamEnvelope): string {
  return typeof event.timestamp === 'string' && event.timestamp
    ? event.timestamp
    : new Date().toISOString();
}

function itemOrder(item: AgentActivityItem): [number, string] {
  return [item.sequence ?? Number.MAX_SAFE_INTEGER, item.timestamp];
}

function sortItems(items: AgentActivityItem[]): AgentActivityItem[] {
  return [...items].sort((a, b) => {
    const [aSeq, aTime] = itemOrder(a);
    const [bSeq, bTime] = itemOrder(b);
    if (aSeq !== bSeq) return aSeq - bSeq;
    return aTime.localeCompare(bTime);
  });
}

function upsertToolItem(state: AgentActivityState, item: AgentActivityItem): AgentActivityState {
  const existing = [...state.activeTools, ...state.completedTools, ...state.failedTools].find(
    (tool) => tool.toolId === item.toolId,
  );
  if (existing && (existing.sequence ?? 0) > (item.sequence ?? 0)) return state;
  const activeTools = state.activeTools.filter((tool) => tool.toolId !== item.toolId);
  const completedTools = state.completedTools.filter((tool) => tool.toolId !== item.toolId);
  const failedTools = state.failedTools.filter((tool) => tool.toolId !== item.toolId);
  if (item.state === 'running' || item.state === 'pending') activeTools.push(item);
  else if (item.state === 'failed' || item.state === 'cancelled') failedTools.push(item);
  else completedTools.push(item);
  return {
    ...state,
    activeTools: sortItems(activeTools),
    completedTools: sortItems(completedTools),
    failedTools: sortItems(failedTools),
  };
}

function withSeenEvent(state: AgentActivityState, event: AgentStreamEnvelope): AgentActivityState {
  const eventId = typeof event.event_id === 'string' ? event.event_id : undefined;
  const sequence =
    typeof event.sequence === 'number' && Number.isFinite(event.sequence)
      ? Math.max(state.lastSequence, event.sequence)
      : state.lastSequence;
  if (!eventId) return { ...state, lastSequence: sequence };
  const seen = [...state.seenEventIds, eventId];
  if (seen.length > MAX_SEEN_EVENTS) seen.splice(0, seen.length - MAX_SEEN_EVENTS);
  return { ...state, lastEventId: eventId, seenEventIds: seen, lastSequence: sequence };
}

function appendStatusItem(state: AgentActivityState, item: AgentActivityItem): AgentActivityState {
  const exists = state.statusHistory.some(
    (entry) =>
      (item.eventId && entry.eventId === item.eventId) ||
      (entry.id === item.id && entry.text === item.text && entry.state === item.state) ||
      (entry.kind === 'status' &&
        entry.phase === item.phase &&
        entry.text === item.text &&
        entry.state === item.state),
  );
  if (exists) return state;
  return { ...state, statusHistory: sortItems([...state.statusHistory, item]) };
}

export function applyAgentEvent(
  inputState: AgentActivityState,
  rawEvent: unknown,
): AgentActivityState {
  if (!rawEvent || typeof rawEvent !== 'object') return inputState;
  const event = rawEvent as AgentStreamEnvelope;
  if (typeof event.type !== 'string') return inputState;
  const eventId = typeof event.event_id === 'string' ? event.event_id : undefined;
  if (eventId && inputState.seenEventIds.includes(eventId)) return inputState;

  const timestamp = eventTimestamp(event);
  const sequence = typeof event.sequence === 'number' ? event.sequence : undefined;
  const runId = typeof event.runId === 'string' ? event.runId : inputState.runId;
  const conversationId =
    typeof event.conversationId === 'string' ? event.conversationId : inputState.conversationId;
  let state = withSeenEvent({ ...inputState, runId, conversationId }, event);

  switch (event.type) {
    case 'run_started': {
      if (state.isAgentRunning) return state;
      return {
        ...state,
        lifecycle: state.lifecycle === 'IDLE' ? 'REQUEST_RECEIVED' : state.lifecycle,
        isAgentRunning: true,
        executionStartedAt: state.executionStartedAt ?? timestamp,
      };
    }
    case 'status': {
      const latestStatusSequence = state.statusHistory
        .filter((entry) => entry.kind === 'status' && typeof entry.sequence === 'number')
        .reduce((max, entry) => Math.max(max, entry.sequence ?? 0), -1);
      if (
        typeof sequence === 'number' &&
        latestStatusSequence >= 0 &&
        sequence < latestStatusSequence
      ) {
        return state;
      }
      const statusState = (
        ['pending', 'running', 'completed', 'failed', 'cancelled'] as const
      ).includes(event.state as never)
        ? (event.state as AgentActivityItem['state'])
        : 'running';
      const phase = typeof event.phase === 'string' ? event.phase : 'execute';
      const text = sanitizeDisplayText(
        event.text,
        statusState === 'completed' ? 'Completed' : 'Working on your request...',
      );
      const id = eventId ?? `status-${phase}-${text}-${sequence ?? timestamp}`;
      const item: AgentActivityItem = {
        id,
        kind: 'status',
        eventId,
        phase,
        state: statusState,
        text,
        timestamp,
        sequence,
        ...(typeof event.toolCallId === 'string' ? { toolId: event.toolCallId } : {}),
      };
      state = appendStatusItem(state, item);
      if (statusState === 'cancelled') {
        return {
          ...state,
          currentPhase: phase,
          activeStatus: text,
          isAgentRunning: false,
          isStreamingResponse: false,
          isCancelled: true,
          executionCompletedAt: state.executionCompletedAt ?? timestamp,
          lifecycle: 'CANCELLED',
          errorMessage: null,
        };
      }
      if (statusState === 'failed') {
        return {
          ...state,
          currentPhase: phase,
          activeStatus: text,
          isAgentRunning: false,
          isStreamingResponse: false,
          isCancelled: false,
          executionCompletedAt: state.executionCompletedAt ?? timestamp,
          lifecycle: 'FAILED',
          errorMessage: state.errorMessage ?? text,
        };
      }
      const isTerminal =
        state.lifecycle === 'COMPLETED' ||
        state.lifecycle === 'CANCELLED' ||
        state.lifecycle === 'FAILED';
      if (isTerminal) return state;
      const running = statusState === 'running' || statusState === 'pending';
      return {
        ...state,
        currentPhase: phase,
        activeStatus: text,
        isAgentRunning: running ? true : state.isAgentRunning,
        executionStartedAt: state.executionStartedAt ?? timestamp,
        lifecycle:
          statusState === 'completed' && phase !== 'respond'
            ? 'TOOL_COMPLETED'
            : running
              ? state.activeTools.length > 0
                ? 'TOOL_EXECUTION'
                : 'AGENT_RUNNING'
              : state.lifecycle,
      };
    }
    case 'tool': {
      const toolId =
        typeof event.tool_id === 'string'
          ? event.tool_id
          : typeof event.toolCallId === 'string'
            ? event.toolCallId
            : (eventId ?? `tool-${timestamp}`);
      const toolName =
        typeof event.tool_name === 'string'
          ? event.tool_name
          : typeof event.toolName === 'string'
            ? event.toolName
            : typeof event.name === 'string'
              ? event.name
              : 'tool';
      const displayName = sanitizeDisplayText(
        event.display_name,
        toolName.replace(/_/g, ' ').replace(/\b\w/g, (char) => char.toUpperCase()),
      );
      const toolState = (
        ['pending', 'running', 'completed', 'failed', 'cancelled'] as const
      ).includes(event.state as never)
        ? (event.state as AgentActivityItem['state'])
        : 'running';
      const item: AgentActivityItem = {
        id: toolId,
        kind: 'tool',
        eventId,
        phase:
          typeof event.phase === 'string'
            ? event.phase
            : toolState === 'running'
              ? 'execute'
              : 'execute',
        state: toolState,
        text:
          toolState === 'running'
            ? `${displayName}...`
            : toolState === 'completed'
              ? `${displayName} completed`
              : `${displayName} failed`,
        timestamp,
        sequence,
        toolId,
        toolName,
        displayName,
        ...(typeof event.duration_ms === 'number'
          ? { durationMs: event.duration_ms }
          : typeof event.durationMs === 'number'
            ? { durationMs: event.durationMs }
            : {}),
      };
      state = upsertToolItem(state, item);
      const running = toolState === 'running' || toolState === 'pending';
      return {
        ...state,
        activeStatus: running
          ? `${displayName}...`
          : toolState === 'completed'
            ? `${displayName} completed`
            : `${displayName} failed`,
        currentPhase: item.phase,
        isAgentRunning: true,
        executionStartedAt: state.executionStartedAt ?? timestamp,
        lifecycle: running ? 'TOOL_EXECUTION' : 'TOOL_COMPLETED',
      };
    }
    case 'content': {
      const next = {
        ...state,
        sawContentEvents: true,
        isStreamingResponse: true,
        isAgentRunning: true,
        executionStartedAt: state.executionStartedAt ?? timestamp,
        lifecycle: 'CONTENT_STREAMING' as const,
      };
      return next;
    }
    case 'assistant_delta': {
      if (state.sawContentEvents) return state;
      return {
        ...state,
        isStreamingResponse: true,
        isAgentRunning: true,
        executionStartedAt: state.executionStartedAt ?? timestamp,
        lifecycle: 'CONTENT_STREAMING',
      };
    }
    case 'done': {
      return {
        ...state,
        activeStatus: null,
        isAgentRunning: false,
        isStreamingResponse: false,
        isCancelled: false,
        executionCompletedAt: timestamp,
        lifecycle: 'COMPLETED',
        errorMessage: null,
      };
    }
    case 'assistant_completed': {
      if (state.lifecycle === 'COMPLETED') return state;
      return {
        ...state,
        activeStatus: null,
        isAgentRunning: false,
        isStreamingResponse: false,
        isCancelled: false,
        executionCompletedAt: timestamp,
        lifecycle: 'COMPLETED',
        errorMessage: null,
      };
    }
    case 'run_cancelled': {
      return {
        ...state,
        activeStatus: 'Stopped',
        isAgentRunning: false,
        isStreamingResponse: false,
        isCancelled: true,
        executionCompletedAt: timestamp,
        lifecycle: 'CANCELLED',
        errorMessage: null,
      };
    }
    case 'run_failed': {
      const message = sanitizeDisplayText(event.error ?? 'The operation could not be completed.');
      return {
        ...state,
        activeStatus: 'Unable to complete the request',
        isAgentRunning: false,
        isStreamingResponse: false,
        isCancelled: false,
        executionCompletedAt: timestamp,
        lifecycle: 'FAILED',
        errorMessage: message,
      };
    }
    case 'error': {
      const message = sanitizeDisplayText(
        event.message ?? event.error ?? 'The operation could not be completed.',
      );
      return {
        ...state,
        activeStatus: 'Unable to complete the request',
        isAgentRunning: false,
        isStreamingResponse: false,
        isCancelled: false,
        executionCompletedAt: timestamp,
        lifecycle: 'FAILED',
        errorMessage: message,
      };
    }
    case 'progress': {
      const label = sanitizeDisplayText(event.label);
      if (state.sawContentEvents) return state;
      if (
        state.statusHistory.some(
          (entry) =>
            entry.kind === 'status' && entry.text === label && entry.phase !== 'understand',
        )
      )
        return state;
      const item: AgentActivityItem = {
        id: eventId ?? `progress-${sequence ?? timestamp}-${label}`,
        kind: 'status',
        eventId,
        phase: state.currentPhase ?? 'execute',
        state: 'running',
        text: label,
        timestamp,
        sequence,
      };
      state = appendStatusItem(state, item);
      return {
        ...state,
        activeStatus: label,
        isAgentRunning: true,
        executionStartedAt: state.executionStartedAt ?? timestamp,
        lifecycle: state.activeTools.length > 0 ? 'TOOL_EXECUTION' : 'AGENT_RUNNING',
      };
    }
    case 'tool_call_started': {
      const legacyToolId =
        typeof event.toolCallId === 'string'
          ? event.toolCallId
          : typeof event.tool_id === 'string'
            ? event.tool_id
            : (eventId ?? `tool-${timestamp}`);
      const existingTool = [
        ...state.activeTools,
        ...state.completedTools,
        ...state.failedTools,
      ].find((tool) => tool.toolId === legacyToolId);
      if (
        existingTool &&
        ((existingTool.sequence ?? 0) >= (sequence ?? 0) || existingTool.state !== 'running')
      ) {
        return state;
      }
      const toolId = legacyToolId;
      const toolName = typeof event.name === 'string' ? event.name : 'tool';
      const displayName = toolName
        .replace(/_/g, ' ')
        .replace(/\b\w/g, (char) => char.toUpperCase());
      return {
        ...state,
        isAgentRunning: true,
        executionStartedAt: state.executionStartedAt ?? timestamp,
        lifecycle: 'TOOL_EXECUTION',
        activeStatus: `${displayName}...`,
        activeTools: sortItems([
          ...state.activeTools,
          {
            id: toolId,
            kind: 'tool',
            eventId,
            phase: 'execute',
            state: 'running',
            text: `${displayName}...`,
            timestamp,
            sequence,
            toolId,
            toolName,
            displayName,
          },
        ]),
      };
    }
    case 'tool_call_finished': {
      const toolId =
        typeof event.toolCallId === 'string'
          ? event.toolCallId
          : typeof event.tool_id === 'string'
            ? event.tool_id
            : '';
      const existing =
        state.activeTools.find((tool) => tool.toolId === toolId) ??
        state.completedTools.find((tool) => tool.toolId === toolId) ??
        state.failedTools.find((tool) => tool.toolId === toolId);
      const toolName = typeof event.name === 'string' ? event.name : (existing?.toolName ?? 'tool');
      const displayName =
        existing?.displayName ??
        toolName.replace(/_/g, ' ').replace(/\b\w/g, (char) => char.toUpperCase());
      const success = event.success !== false;
      const item: AgentActivityItem = {
        id: toolId || eventId || `tool-${timestamp}`,
        kind: 'tool',
        eventId,
        phase: existing?.phase ?? 'execute',
        state: success ? 'completed' : 'failed',
        text: success ? `${displayName} completed` : `${displayName} failed`,
        timestamp,
        sequence,
        toolId: toolId || undefined,
        toolName,
        displayName,
        ...(typeof event.durationMs === 'number' ? { durationMs: event.durationMs } : {}),
      };
      state = upsertToolItem(state, item);
      return {
        ...state,
        isAgentRunning: true,
        lifecycle: 'TOOL_COMPLETED',
      };
    }
    default:
      return state;
  }
}

export function formatActivityDuration(
  startedAt: string | null,
  completedAt?: string | null,
): string {
  if (!startedAt) return '0.0s';
  const start = Date.parse(startedAt);
  const end = completedAt ? Date.parse(completedAt) : Date.now();
  if (Number.isNaN(start) || Number.isNaN(end)) return '0.0s';
  const seconds = Math.max(0, (end - start) / 1000);
  if (seconds < 60) return `${seconds.toFixed(1)}s`;
  const minutes = Math.floor(seconds / 60);
  const rest = Math.round(seconds % 60);
  return `${minutes}m ${rest}s`;
}

export function activityItemsForDisplay(state: AgentActivityState): AgentActivityItem[] {
  const toolItems = [...state.completedTools, ...state.failedTools, ...state.activeTools];
  const toolIds = new Set(toolItems.map((item) => item.toolId).filter(Boolean) as string[]);
  const statusItems = state.statusHistory.filter(
    (item) =>
      item.kind === 'status' &&
      !(item.toolId && toolIds.has(item.toolId)) &&
      !(item.state === 'completed' && item.phase === 'respond'),
  );
  return sortItems([...statusItems, ...toolItems]);
}

export function isComplexAgentActivity(state: AgentActivityState): boolean {
  const totalTools =
    state.activeTools.length + state.completedTools.length + state.failedTools.length;
  if (totalTools > 1) return true;
  return state.statusHistory.some((item) =>
    ['compare', 'file', 'analyze', 'read', 'memory'].includes(item.phase),
  );
}

export function shouldShowCompletedActivity(state: AgentActivityState): boolean {
  return (
    isComplexAgentActivity(state) ||
    state.statusHistory.length > 2 ||
    state.completedTools.length + state.failedTools.length > 0
  );
}
