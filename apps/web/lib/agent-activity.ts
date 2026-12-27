export type AgentActivityLifecycle =
  | 'IDLE'
  | 'REQUEST_RECEIVED'
  | 'AGENT_RUNNING'
  | 'TOOL_EXECUTION'
  | 'TOOL_COMPLETED'
  | 'TOOL_FAILED'
  | 'CONTENT_STREAMING'
  | 'COMPLETED'
  | 'CANCELLED'
  | 'FAILED'
  | 'INTERRUPTED'
  | 'RECONNECTING';

export type AgentActivityDisplayMode = 'pill' | 'drawer' | 'timeline';
export type AgentActivityItemKind = 'status' | 'tool';
export type AgentConnectionState =
  'idle' | 'connecting' | 'connected' | 'reconnecting' | 'interrupted' | 'closed';
export type AgentOperationStatus = 'idle' | 'running' | 'completed' | 'failed' | 'cancelled';

export interface AgentOperationProgress {
  current: number;
  total: number;
  unit?: string;
}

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
  progress?: AgentOperationProgress;
}

export interface AgentActivityState {
  activeStatus: string | null;
  activeStatusState: AgentActivityItem['state'] | null;
  statusHistory: AgentActivityItem[];
  activeTools: AgentActivityItem[];
  completedTools: AgentActivityItem[];
  failedTools: AgentActivityItem[];
  activeOperationId: string | null;
  activeOperation: AgentActivityItem | null;
  activeProgress: AgentOperationProgress | null;
  operationStatus: AgentOperationStatus;
  currentPhase: string | null;
  isAgentRunning: boolean;
  isStreamingResponse: boolean;
  isCancelled: boolean;
  executionStartedAt: string | null;
  executionCompletedAt: string | null;
  activityDisplayMode: AgentActivityDisplayMode;
  lifecycle: AgentActivityLifecycle;
  connectionState: AgentConnectionState;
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
  operation_id?: string;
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
  progress?: unknown;
}

const MAX_SEEN_EVENTS = 500;
const MAX_STATUS_ITEMS = 80;
const MAX_TOOL_ITEMS = 80;

function sanitizeDisplayText(value: unknown, fallback?: string): string | null {
  if (typeof value !== 'string') return fallback ?? null;
  const cleaned = Array.from(value)
    .map((char) => {
      const code = char.charCodeAt(0);
      return code < 32 || code === 127 ? ' ' : char;
    })
    .join('')
    .replace(/https?:\/\/\S+/gi, '')
    .replace(/\bBearer\s+[A-Za-z0-9._-]+/gi, '')
    .replace(/\b(?:sk|hf|ghp|github_pat|pk|rk)[_-][A-Za-z0-9_-]+/g, '')
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return fallback ?? null;
  return cleaned.length > 80 ? `${cleaned.slice(0, 79)}…` : cleaned;
}

function humanizeToolName(toolName: string): string {
  const words = toolName
    .replace(/[^a-zA-Z0-9]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase());
  return words.length ? words.join(' ') : 'Tool';
}

function normalizeProgress(raw: unknown): AgentOperationProgress | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const candidate = raw as { current?: unknown; total?: unknown; unit?: unknown };
  const current = candidate.current;
  const total = candidate.total;
  if (
    typeof current !== 'number' ||
    typeof total !== 'number' ||
    !Number.isFinite(current) ||
    !Number.isFinite(total) ||
    !Number.isInteger(current) ||
    !Number.isInteger(total) ||
    current < 0 ||
    total <= 0 ||
    current > total
  ) {
    return undefined;
  }
  const unit = typeof candidate.unit === 'string' ? sanitizeDisplayText(candidate.unit) : null;
  return { current, total, ...(unit ? { unit } : {}) };
}

export function formatAgentProgress(progress: AgentOperationProgress): string {
  const unit = progress.unit ? ` ${progress.unit}` : '';
  return `${progress.current.toLocaleString('en-US')} of ${progress.total.toLocaleString('en-US')}${unit}`;
}

function deriveState(state: AgentActivityState): AgentActivityState {
  const activeOperation = state.activeTools.at(-1) ?? null;
  const operationStatus: AgentOperationStatus = activeOperation
    ? 'running'
    : state.lifecycle === 'FAILED' || state.lifecycle === 'INTERRUPTED'
      ? 'failed'
      : state.lifecycle === 'CANCELLED'
        ? 'cancelled'
        : state.lifecycle === 'COMPLETED'
          ? 'completed'
          : state.isAgentRunning
            ? 'running'
            : 'idle';
  const connectionState: AgentConnectionState =
    state.lifecycle === 'RECONNECTING'
      ? 'reconnecting'
      : state.lifecycle === 'INTERRUPTED'
        ? 'interrupted'
        : state.lifecycle === 'REQUEST_RECEIVED'
          ? 'connecting'
          : state.lifecycle === 'IDLE'
            ? 'idle'
            : state.lifecycle === 'COMPLETED' ||
                state.lifecycle === 'CANCELLED' ||
                state.lifecycle === 'FAILED'
              ? 'closed'
              : 'connected';
  return {
    ...state,
    activeOperation,
    activeOperationId: activeOperation?.toolId ?? null,
    activeProgress: activeOperation?.progress ?? null,
    operationStatus,
    connectionState,
  };
}

export function createAgentActivityState(conversationId: string | null = null): AgentActivityState {
  return deriveState({
    activeStatus: null,
    activeStatusState: null,
    statusHistory: [],
    activeTools: [],
    completedTools: [],
    failedTools: [],
    activeOperationId: null,
    activeOperation: null,
    activeProgress: null,
    operationStatus: 'idle',
    currentPhase: null,
    isAgentRunning: false,
    isStreamingResponse: false,
    isCancelled: false,
    executionStartedAt: null,
    executionCompletedAt: null,
    activityDisplayMode: 'pill',
    lifecycle: 'IDLE',
    connectionState: 'idle',
    runId: null,
    conversationId,
    lastEventId: null,
    lastSequence: 0,
    seenEventIds: [],
    sawContentEvents: false,
    expanded: false,
    errorMessage: null,
    reconnectAttempt: 0,
  });
}

export function beginAgentRequest(
  state: AgentActivityState,
  conversationId: string | null = null,
): AgentActivityState {
  const startedAt = new Date().toISOString();
  // No local placeholder activity is seeded here. The first visible narration is
  // always produced by a real backend status/tool event.
  return deriveState({
    ...createAgentActivityState(conversationId ?? state.conversationId),
    isAgentRunning: true,
    lifecycle: 'REQUEST_RECEIVED',
    connectionState: 'connecting',
    executionStartedAt: startedAt,
  });
}

export function markReconnecting(state: AgentActivityState): AgentActivityState {
  if (
    state.lifecycle === 'COMPLETED' ||
    state.lifecycle === 'CANCELLED' ||
    state.lifecycle === 'FAILED'
  )
    return state;
  return deriveState({
    ...state,
    lifecycle: 'RECONNECTING',
    isAgentRunning: true,
    reconnectAttempt: state.reconnectAttempt + 1,
    activeStatus: state.activeStatus ?? 'Reconnecting...',
    activeStatusState: null,
  });
}

export function markInterrupted(
  state: AgentActivityState,
  message = 'Connection interrupted. Please retry.',
): AgentActivityState {
  if (state.lifecycle === 'COMPLETED' || state.lifecycle === 'CANCELLED') return state;
  const timestamp = new Date().toISOString();
  const settled = settleRunningActivity(state, 'failed', timestamp, 'interrupted');
  return deriveState({
    ...settled,
    lifecycle: 'INTERRUPTED',
    isAgentRunning: false,
    isStreamingResponse: false,
    executionCompletedAt: state.executionCompletedAt ?? timestamp,
    activeStatus: 'Connection interrupted',
    activeStatusState: 'failed',
    activeOperationId: null,
    activeProgress: null,
    errorMessage: message,
  });
}

export function settlePersistedActivity(
  state: AgentActivityState,
  completedAt?: string | null,
): AgentActivityState {
  const timestamp =
    state.executionCompletedAt ??
    (completedAt && !Number.isNaN(Date.parse(completedAt)) ? completedAt : null) ??
    new Date().toISOString();
  if (state.lifecycle === 'CANCELLED') {
    return deriveState({
      ...settleRunningActivity(state, 'cancelled', timestamp),
      lifecycle: 'CANCELLED',
      isAgentRunning: false,
      isStreamingResponse: false,
      isCancelled: true,
      executionCompletedAt: timestamp,
    });
  }
  if (state.lifecycle === 'FAILED' || state.lifecycle === 'INTERRUPTED') {
    return deriveState({
      ...settleRunningActivity(state, 'failed', timestamp),
      lifecycle: state.lifecycle,
      isAgentRunning: false,
      isStreamingResponse: false,
      executionCompletedAt: timestamp,
    });
  }
  return deriveState({
    ...settleRunningActivity(state, 'completed', timestamp),
    lifecycle: 'COMPLETED',
    isAgentRunning: false,
    isStreamingResponse: false,
    isCancelled: false,
    activeStatus: null,
    activeStatusState: null,
    executionCompletedAt: timestamp,
    errorMessage: null,
  });
}

export function setActivityDisplayMode(
  state: AgentActivityState,
  mode: AgentActivityDisplayMode,
): AgentActivityState {
  return deriveState({ ...state, activityDisplayMode: mode });
}

export function setActivityExpanded(
  state: AgentActivityState,
  expanded: boolean,
): AgentActivityState {
  return deriveState({ ...state, expanded });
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

function capItems(items: AgentActivityItem[]): AgentActivityItem[] {
  const sorted = sortItems(items);
  return sorted.length > MAX_STATUS_ITEMS ? sorted.slice(-MAX_STATUS_ITEMS) : sorted;
}

function upsertToolItem(state: AgentActivityState, item: AgentActivityItem): AgentActivityState {
  const existing = [...state.activeTools, ...state.completedTools, ...state.failedTools].find(
    (tool) => tool.toolId === item.toolId,
  );
  if (existing && (existing.sequence ?? 0) > (item.sequence ?? 0)) return state;
  if (existing && existing.state !== 'running' && item.state === 'running') return state;
  const activeTools = state.activeTools.filter((tool) => tool.toolId !== item.toolId);
  const completedTools = state.completedTools.filter((tool) => tool.toolId !== item.toolId);
  const failedTools = state.failedTools.filter((tool) => tool.toolId !== item.toolId);
  if (item.state === 'running' || item.state === 'pending') activeTools.push(item);
  else if (item.state === 'failed' || item.state === 'cancelled') failedTools.push(item);
  else completedTools.push(item);
  return {
    ...state,
    activeTools: sortItems(activeTools).slice(-MAX_TOOL_ITEMS),
    completedTools: sortItems(completedTools).slice(-MAX_TOOL_ITEMS),
    failedTools: sortItems(failedTools).slice(-MAX_TOOL_ITEMS),
  };
}

function settleRunningActivity(
  state: AgentActivityState,
  terminal: 'completed' | 'failed' | 'cancelled',
  timestamp: string,
  suffix?: string,
): AgentActivityState {
  const statusHistory = state.statusHistory.map((item) =>
    item.state === 'running' || item.state === 'pending'
      ? { ...item, state: terminal, text: item.text.replace(/\.\.\.$/, '') }
      : item,
  );
  const activeTools = state.activeTools;
  if (!activeTools.length) {
    return { ...state, statusHistory };
  }
  const settledTools = activeTools.map((item) => ({
    ...item,
    state: terminal,
    text: suffix
      ? `${item.displayName ?? item.text.replace(/\.\.\.$/, '')} ${suffix}`
      : item.text.replace(/\.\.\.$/, ''),
    timestamp: item.timestamp || timestamp,
  }));
  return {
    ...state,
    statusHistory,
    activeTools: [],
    ...(terminal === 'completed'
      ? {
          completedTools: sortItems([...state.completedTools, ...settledTools]).slice(
            -MAX_TOOL_ITEMS,
          ),
        }
      : { failedTools: sortItems([...state.failedTools, ...settledTools]).slice(-MAX_TOOL_ITEMS) }),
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
        entry.state === item.state &&
        (entry.sequence === item.sequence || item.sequence === undefined)),
  );
  if (exists) return state;
  return { ...state, statusHistory: capItems([...state.statusHistory, item]) };
}

function updateActiveTool(
  state: AgentActivityState,
  operationId: string,
  patch: Partial<AgentActivityItem>,
): AgentActivityState {
  const activeTools = state.activeTools.map((tool) =>
    tool.toolId === operationId ? { ...tool, ...patch } : tool,
  );
  return { ...state, activeTools };
}

function applyAgentEventInner(
  inputState: AgentActivityState,
  event: AgentStreamEnvelope,
): AgentActivityState {
  const eventId = typeof event.event_id === 'string' ? event.event_id : undefined;
  if (eventId && inputState.seenEventIds.includes(eventId)) return inputState;

  const eventRunId = typeof event.runId === 'string' && event.runId ? event.runId : undefined;
  if (eventRunId && inputState.runId && eventRunId !== inputState.runId) return inputState;

  const sequence =
    typeof event.sequence === 'number' && Number.isFinite(event.sequence)
      ? event.sequence
      : undefined;
  if (sequence !== undefined && inputState.lastSequence > 0 && sequence < inputState.lastSequence) {
    return inputState;
  }

  const timestamp = eventTimestamp(event);
  const conversationId =
    typeof event.conversationId === 'string' ? event.conversationId : inputState.conversationId;
  let state = withSeenEvent(
    {
      ...inputState,
      runId: eventRunId ?? inputState.runId,
      conversationId,
      reconnectAttempt: eventRunId
        ? Math.min(inputState.reconnectAttempt, 0)
        : inputState.reconnectAttempt,
    },
    event,
  );

  switch (event.type) {
    case 'run_started': {
      if (state.isAgentRunning && state.lifecycle !== 'REQUEST_RECEIVED') return state;
      return {
        ...state,
        lifecycle:
          state.lifecycle === 'IDLE' || state.lifecycle === 'REQUEST_RECEIVED'
            ? 'AGENT_RUNNING'
            : state.lifecycle,
        isAgentRunning: true,
        connectionState: 'connected',
        executionStartedAt: state.executionStartedAt ?? timestamp,
      };
    }
    case 'status': {
      const statusState = (
        ['pending', 'running', 'completed', 'failed', 'cancelled'] as const
      ).includes(event.state as never)
        ? (event.state as AgentActivityItem['state'])
        : 'running';
      const phase = typeof event.phase === 'string' && event.phase ? event.phase : 'execute';
      const text = sanitizeDisplayText(
        event.text,
        statusState === 'completed' ? 'Operation complete' : undefined,
      );
      if (!text) return state;
      const operationId =
        typeof event.operation_id === 'string' && event.operation_id
          ? event.operation_id
          : typeof event.toolCallId === 'string' && event.toolCallId
            ? event.toolCallId
            : typeof event.tool_id === 'string' && event.tool_id
              ? event.tool_id
              : undefined;
      const progress = normalizeProgress(event.progress);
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
        ...(operationId ? { toolId: operationId } : {}),
        ...(progress ? { progress } : {}),
      };
      if (statusState === 'running' || statusState === 'pending') {
        state = {
          ...state,
          statusHistory: state.statusHistory.map((entry) =>
            entry.kind === 'status' &&
            entry.state === 'running' &&
            entry.id !== item.id &&
            (!operationId || entry.toolId !== operationId)
              ? { ...entry, state: 'completed', text: entry.text.replace(/\.\.\.$/, '') }
              : entry,
          ),
        };
      }
      state = appendStatusItem(state, item);

      if (operationId && state.activeTools.some((tool) => tool.toolId === operationId)) {
        state = updateActiveTool(state, operationId, {
          phase,
          text,
          ...(progress ? { progress } : {}),
        });
      }

      if (statusState === 'cancelled') {
        state = settleRunningActivity(state, 'cancelled', timestamp);
        return {
          ...state,
          currentPhase: phase,
          activeStatus: text,
          activeStatusState: 'cancelled',
          isAgentRunning: false,
          isStreamingResponse: false,
          isCancelled: true,
          executionCompletedAt: state.executionCompletedAt ?? timestamp,
          lifecycle: 'CANCELLED',
          activeOperationId: null,
          activeProgress: null,
          errorMessage: null,
        };
      }
      if (statusState === 'failed') {
        // A failed tool status is part of a still-running agent turn. Only an
        // agent-level failed status (without an operation id) terminates the run.
        if (operationId) {
          return {
            ...state,
            currentPhase: phase,
            activeStatus: text,
            activeStatusState: 'failed',
            lifecycle: 'TOOL_FAILED',
            activeOperationId: null,
            activeProgress: progress ?? null,
          };
        }
        state = settleRunningActivity(state, 'failed', timestamp);
        return {
          ...state,
          currentPhase: phase,
          activeStatus: text,
          activeStatusState: 'failed',
          isAgentRunning: false,
          isStreamingResponse: false,
          isCancelled: false,
          executionCompletedAt: state.executionCompletedAt ?? timestamp,
          lifecycle: 'FAILED',
          activeOperationId: null,
          activeProgress: null,
          errorMessage: state.errorMessage ?? text,
        };
      }
      if (
        state.lifecycle === 'COMPLETED' ||
        state.lifecycle === 'CANCELLED' ||
        state.lifecycle === 'FAILED'
      ) {
        return state;
      }
      const running = statusState === 'running' || statusState === 'pending';
      return {
        ...state,
        currentPhase: phase,
        activeStatus: statusState === 'pending' ? state.activeStatus : text,
        activeStatusState: statusState === 'pending' ? state.activeStatusState : statusState,
        activeOperationId: running ? (operationId ?? null) : null,
        activeProgress: running ? (progress ?? null) : null,
        executionStartedAt: state.executionStartedAt ?? timestamp,
        lifecycle:
          statusState === 'completed'
            ? 'TOOL_COMPLETED'
            : running
              ? state.activeTools.length > 0
                ? 'TOOL_EXECUTION'
                : phase === 'respond' && state.isStreamingResponse
                  ? 'CONTENT_STREAMING'
                  : 'AGENT_RUNNING'
              : state.lifecycle,
        connectionState: 'connected',
      };
    }
    case 'tool': {
      const operationId =
        typeof event.operation_id === 'string' && event.operation_id
          ? event.operation_id
          : typeof event.tool_id === 'string' && event.tool_id
            ? event.tool_id
            : typeof event.toolCallId === 'string' && event.toolCallId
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
      const displayName =
        sanitizeDisplayText(event.display_name, humanizeToolName(toolName)) ??
        humanizeToolName(toolName);
      const toolState = (
        ['pending', 'running', 'completed', 'failed', 'cancelled'] as const
      ).includes(event.state as never)
        ? (event.state as AgentActivityItem['state'])
        : 'running';
      const text =
        sanitizeDisplayText(event.text) ??
        (toolState === 'running' || toolState === 'pending'
          ? `${displayName}...`
          : toolState === 'completed'
            ? `${displayName} completed`
            : toolState === 'cancelled'
              ? `${displayName} cancelled`
              : `${displayName} failed`);
      const phase = typeof event.phase === 'string' && event.phase ? event.phase : 'execute';
      const existingTool = [
        ...state.activeTools,
        ...state.completedTools,
        ...state.failedTools,
      ].find((tool) => tool.toolId === operationId);
      const item: AgentActivityItem = {
        id: operationId,
        kind: 'tool',
        eventId,
        phase,
        state: toolState,
        text,
        timestamp: existingTool?.timestamp ?? timestamp,
        sequence: existingTool?.sequence ?? sequence,
        toolId: operationId,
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
        activeStatus: item.text,
        activeStatusState: toolState,
        currentPhase: phase,
        isAgentRunning: state.isAgentRunning || running || state.lifecycle !== 'IDLE',
        executionStartedAt: state.executionStartedAt ?? timestamp,
        lifecycle: running
          ? 'TOOL_EXECUTION'
          : toolState === 'cancelled'
            ? 'TOOL_FAILED'
            : toolState === 'failed'
              ? 'TOOL_FAILED'
              : 'TOOL_COMPLETED',
        activeOperationId: running ? operationId : null,
        activeProgress: null,
        connectionState: 'connected',
      };
    }
    case 'content': {
      return {
        ...state,
        sawContentEvents: true,
        isStreamingResponse: true,
        isAgentRunning: true,
        executionStartedAt: state.executionStartedAt ?? timestamp,
        lifecycle: 'CONTENT_STREAMING',
        connectionState: 'connected',
        activeOperationId: null,
        activeProgress: null,
      };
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
    case 'done':
    case 'assistant_completed': {
      if (state.lifecycle === 'COMPLETED') return state;
      state = settleRunningActivity(state, 'completed', timestamp);
      return {
        ...state,
        activeStatus: null,
        activeStatusState: null,
        isAgentRunning: false,
        isStreamingResponse: false,
        isCancelled: false,
        executionCompletedAt: timestamp,
        lifecycle: 'COMPLETED',
        activeOperationId: null,
        activeProgress: null,
        errorMessage: null,
      };
    }
    case 'run_cancelled': {
      state = settleRunningActivity(state, 'cancelled', timestamp);
      return {
        ...state,
        activeStatus: 'Stopped',
        activeStatusState: 'cancelled',
        isAgentRunning: false,
        isStreamingResponse: false,
        isCancelled: true,
        executionCompletedAt: timestamp,
        lifecycle: 'CANCELLED',
        activeOperationId: null,
        activeProgress: null,
        errorMessage: null,
      };
    }
    case 'run_failed': {
      const message =
        sanitizeDisplayText(
          event.error ?? event.message,
          'The operation could not be completed.',
        ) ?? 'The operation could not be completed.';
      state = settleRunningActivity(state, 'failed', timestamp);
      return {
        ...state,
        activeStatus: 'Unable to complete the request',
        activeStatusState: 'failed',
        isAgentRunning: false,
        isStreamingResponse: false,
        isCancelled: false,
        executionCompletedAt: timestamp,
        lifecycle: 'FAILED',
        activeOperationId: null,
        activeProgress: null,
        errorMessage: message,
      };
    }
    case 'error': {
      const message =
        sanitizeDisplayText(
          event.message ?? event.error,
          'The operation could not be completed.',
        ) ?? 'The operation could not be completed.';
      state = settleRunningActivity(state, 'failed', timestamp);
      return {
        ...state,
        activeStatus: 'Unable to complete the request',
        activeStatusState: 'failed',
        isAgentRunning: false,
        isStreamingResponse: false,
        isCancelled: false,
        executionCompletedAt: timestamp,
        lifecycle: 'FAILED',
        activeOperationId: null,
        activeProgress: null,
        errorMessage: message,
      };
    }
    case 'progress': {
      const label = sanitizeDisplayText(event.label);
      if (!label) return state;
      if (state.sawContentEvents) return state;
      if (
        state.statusHistory.some(
          (entry) => entry.kind === 'status' && entry.text === label && entry.state === 'completed',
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
        activeStatusState: 'running',
        isAgentRunning: true,
        executionStartedAt: state.executionStartedAt ?? timestamp,
        lifecycle: state.activeTools.length > 0 ? 'TOOL_EXECUTION' : 'AGENT_RUNNING',
        connectionState: 'connected',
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
      const toolName = typeof event.name === 'string' ? event.name : 'tool';
      const displayName = humanizeToolName(toolName);
      const text = `${displayName}...`;
      return {
        ...state,
        isAgentRunning: true,
        executionStartedAt: state.executionStartedAt ?? timestamp,
        lifecycle: 'TOOL_EXECUTION',
        activeStatus: text,
        activeStatusState: 'running',
        activeOperationId: legacyToolId,
        activeTools: sortItems([
          ...state.activeTools,
          {
            id: legacyToolId,
            kind: 'tool',
            eventId,
            phase: 'execute',
            state: 'running',
            text,
            timestamp,
            sequence,
            toolId: legacyToolId,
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
      const displayName = existing?.displayName ?? humanizeToolName(toolName);
      const success = event.success !== false;
      const text = success ? `${displayName} complete` : `${displayName} failed`;
      const item: AgentActivityItem = {
        id: toolId || eventId || `tool-${timestamp}`,
        kind: 'tool',
        eventId,
        phase: existing?.phase ?? 'execute',
        state: success ? 'completed' : 'failed',
        text,
        timestamp: existing?.timestamp ?? timestamp,
        sequence: existing?.sequence ?? sequence,
        toolId: toolId || undefined,
        toolName,
        displayName,
        ...(typeof event.durationMs === 'number' ? { durationMs: event.durationMs } : {}),
      };
      state = upsertToolItem(state, item);
      return {
        ...state,
        activeStatus: text,
        activeStatusState: success ? 'completed' : 'failed',
        isAgentRunning: state.isAgentRunning || success,
        lifecycle: success ? 'TOOL_COMPLETED' : 'TOOL_FAILED',
        activeOperationId: null,
        activeProgress: null,
      };
    }
    default:
      return state;
  }
}

function logActivityDev(
  event: AgentStreamEnvelope,
  before: AgentActivityState,
  after: AgentActivityState,
): void {
  if (typeof process === 'undefined' || process.env?.NODE_ENV !== 'development') return;
  if (typeof console === 'undefined') return;
  if (before === after) return;
  // eslint-disable-next-line no-console
  console.debug('[agent-activity] event applied', {
    source: 'frontend.reducer',
    runId: event.runId ?? before.runId,
    eventId: event.event_id ?? null,
    operationId:
      event.operation_id ?? event.tool_id ?? event.toolCallId ?? after.activeOperationId ?? null,
    eventType: event.type,
    sequence: event.sequence ?? null,
    timestamp: event.timestamp ?? null,
    from: before.lifecycle,
    to: after.lifecycle,
    state: after.lifecycle,
    activeStatus: after.activeStatus,
  });
}

function assertRunningStatusHasExecutionTrace(event: AgentStreamEnvelope): void {
  if (typeof process === 'undefined' || process.env?.NODE_ENV !== 'development') return;
  if (event.type !== 'status' || (event.state && event.state !== 'running')) return;
  const hasExecution =
    Boolean(event.event_id) &&
    Boolean(
      event.operation_id ||
      event.toolCallId ||
      event.tool_id ||
      event.phase === 'model' ||
      event.phase === 'respond',
    );
  if (!hasExecution && typeof console !== 'undefined' && typeof console.warn === 'function') {
    console.warn('[agent-activity] Running narration without a valid execution event', {
      type: event.type,
      eventId: event.event_id ?? null,
      operationId: event.operation_id ?? null,
      phase: event.phase ?? null,
      text: event.text ?? null,
    });
  }
}

export function applyAgentEvent(
  inputState: AgentActivityState,
  rawEvent: unknown,
): AgentActivityState {
  if (!rawEvent || typeof rawEvent !== 'object') return inputState;
  const event = rawEvent as AgentStreamEnvelope;
  if (typeof event.type !== 'string') return inputState;
  assertRunningStatusHasExecutionTrace(event);
  const next = applyAgentEventInner(inputState, event);
  if (next === inputState) return inputState;
  const derived = deriveState(next);
  logActivityDev(event, inputState, derived);
  return derived;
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
  if (totalTools > 0) return true;
  return state.statusHistory.some((item) =>
    ['compare', 'file', 'analyze', 'read', 'memory', 'retrieve', 'search'].includes(item.phase),
  );
}

export function shouldShowCompletedActivity(state: AgentActivityState): boolean {
  return (
    isComplexAgentActivity(state) ||
    state.statusHistory.length > 2 ||
    state.completedTools.length + state.failedTools.length > 0
  );
}
