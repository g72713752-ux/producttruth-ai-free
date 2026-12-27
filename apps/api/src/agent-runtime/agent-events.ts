import type {
  AgentContentEvent,
  AgentDoneEvent,
  AgentErrorEvent,
  AgentOperationProgress,
  AgentStatusEvent,
  AgentStatusState,
  AgentStreamEvent,
  AgentToolEvent,
} from './agent.types';
import { createLogger } from '@producttruth/logger';
import {
  getToolStatus,
  sanitizeStatusText,
  statusEventText,
  statusForStep,
} from './agent-status.service';

export interface LegacyProgressEvent {
  type: 'progress';
  label: string;
  conversationId: string;
  runId: string;
}

type ForwardableEvent = AgentStreamEvent | LegacyProgressEvent;

const logger = createLogger({ service: 'api-agent-events' });

export interface AgentEventEmitterOptions {
  runId: string;
  conversationId: string;
  sink?: (event: AgentStreamEvent) => void;
  publish?: (event: AgentStreamEvent) => void;
  persist?: (event: AgentStreamEvent) => void;
}

function eventIdOf(event: AgentStreamEvent): string | undefined {
  return 'event_id' in event ? event.event_id : undefined;
}

function isTerminalEvent(event: AgentStreamEvent): boolean {
  return (
    event.type === 'done' ||
    event.type === 'run_cancelled' ||
    event.type === 'run_failed' ||
    (event.type === 'error' &&
      !('statusCode' in event && event.statusCode && event.statusCode < 500))
  );
}

function isPersistedActivity(event: AgentStreamEvent): boolean {
  return (
    event.type === 'status' ||
    event.type === 'tool' ||
    event.type === 'done' ||
    event.type === 'error' ||
    event.type === 'run_cancelled' ||
    event.type === 'run_failed'
  );
}

function isNewProtocolEvent(event: ForwardableEvent): boolean {
  return (
    event.type === 'status' ||
    event.type === 'tool' ||
    event.type === 'content' ||
    event.type === 'done' ||
    (event.type === 'error' && 'event_id' in event)
  );
}

export class AgentEventEmitter {
  private sequence = 0;
  private started = false;
  private terminal = false;
  private lastRunningKey = '';
  private lastProgressKey = '';
  private readonly activeOperations = new Map<string, { toolName: string; startedAt: number }>();
  private activityEvents: AgentStreamEvent[] = [];

  constructor(private readonly options: AgentEventEmitterOptions) {}

  get lastEventId(): string | undefined {
    const last = this.activityEvents[this.activityEvents.length - 1];
    return last ? eventIdOf(last) : undefined;
  }

  isTerminal(): boolean {
    return this.terminal;
  }

  getActivityEvents(): AgentStreamEvent[] {
    return [...this.activityEvents];
  }

  private nextEventId(): string {
    this.sequence += 1;
    const suffix = String(this.sequence).padStart(4, '0');
    return `evt_${this.options.runId.slice(0, 8)}_${suffix}`;
  }

  private dispatch(event: AgentStreamEvent, persisted?: boolean): void {
    const enriched =
      isNewProtocolEvent(event) && !eventIdOf(event)
        ? ({
            ...event,
            event_id: this.nextEventId(),
            timestamp: new Date().toISOString(),
            sequence: ++this.sequence,
          } as AgentStreamEvent)
        : event;
    logger.debug('Agent event emitted', {
      event: 'agent.event',
      run_id: this.options.runId,
      conversation_id: this.options.conversationId,
      event_id: eventIdOf(enriched) ?? null,
      event_type: enriched.type,
      operation_id: (('operation_id' in enriched && enriched.operation_id) ||
        ('toolCallId' in enriched && enriched.toolCallId) ||
        ('tool_id' in enriched && enriched.tool_id) ||
        null) as string | null,
      sequence:
        'sequence' in enriched && typeof enriched.sequence === 'number' ? enriched.sequence : null,
    });
    if (isPersistedActivity(enriched) || persisted) {
      this.activityEvents.push(enriched);
      if (this.activityEvents.length > 200) this.activityEvents.shift();
      this.options.persist?.(enriched);
    }
    if (isTerminalEvent(enriched)) this.terminal = true;
    try {
      this.options.sink?.(enriched);
    } catch {
      // A disconnected client must never stop the backend agent.
    }
    try {
      this.options.publish?.(enriched);
    } catch {
      // Event hub failures must not break execution.
    }
  }

  private dispatchLegacy(
    event: Exclude<
      ForwardableEvent,
      | AgentStatusEvent
      | AgentToolEvent
      | AgentContentEvent
      | AgentDoneEvent
      | AgentErrorEvent
      | LegacyProgressEvent
    >,
  ): void {
    const enriched = {
      ...event,
      event_id: this.nextEventId(),
      timestamp: new Date().toISOString(),
      sequence: ++this.sequence,
    } as unknown as AgentStreamEvent;
    this.dispatch(enriched);
  }

  private dispatchProgress(event: LegacyProgressEvent): void {
    const enriched = {
      ...event,
      event_id: this.nextEventId(),
      timestamp: new Date().toISOString(),
      sequence: ++this.sequence,
    } as unknown as AgentStreamEvent;
    this.dispatch(enriched);
  }

  status(
    phase: string,
    text: string,
    state: AgentStatusState = 'running',
    options: {
      toolCallId?: string;
      operationId?: string;
      progress?: AgentOperationProgress;
      legacyLabel?: string;
    } = {},
  ): void {
    if (this.terminal) return;
    const safeText = sanitizeStatusText(text);
    const progressKey = options.progress
      ? `:${options.progress.current}/${options.progress.total}/${options.progress.unit ?? ''}`
      : '';
    const key = `${options.operationId ?? options.toolCallId ?? ''}:${phase}:${state}:${safeText}${progressKey}`;
    if (state === 'running' && key === this.lastRunningKey) return;
    if (state === 'running') this.lastRunningKey = key;
    else if (state !== 'pending') this.lastRunningKey = '';
    const event: AgentStatusEvent = {
      type: 'status',
      event_id: '',
      runId: this.options.runId,
      conversationId: this.options.conversationId,
      state,
      phase,
      text: safeText,
      timestamp: '',
      ...(options.toolCallId ? { toolCallId: options.toolCallId } : {}),
      ...(options.operationId ? { operation_id: options.operationId } : {}),
      ...(options.progress ? { progress: options.progress } : {}),
    };
    this.dispatch(event);
    if (options.legacyLabel) {
      this.dispatchProgress({
        type: 'progress',
        label: options.legacyLabel,
        conversationId: this.options.conversationId,
        runId: this.options.runId,
      });
    }
  }

  statusForStep(state: string, label?: string): void {
    const meta = statusForStep(state, label);
    if (!meta) return;
    this.status(meta.phase, meta.text, 'running', label ? { legacyLabel: label } : {});
  }

  /**
   * Reports real operation progress supplied by an executing tool. Invalid
   * counts/percentages are rejected instead of being displayed or guessed.
   */
  progress(operationId: string, toolName: string, report: AgentOperationProgress): void {
    if (this.terminal) return;
    if (!operationId || typeof operationId !== 'string') return;
    if (!report || typeof report !== 'object') return;
    const meta = getToolStatus(toolName);
    const safeMessage = sanitizeStatusText(report.message || meta.label);
    let normalizedProgress: AgentOperationProgress | undefined;
    if (report.current !== undefined || report.total !== undefined) {
      const { current, total } = report;
      const validCurrent = typeof current === 'number' && Number.isFinite(current) && current >= 0;
      const validTotal = typeof total === 'number' && Number.isFinite(total) && total > 0;
      if (
        !validCurrent ||
        !validTotal ||
        !Number.isInteger(current) ||
        !Number.isInteger(total) ||
        current > total
      ) {
        logger.warn('Invalid tool progress rejected', {
          event: 'agent.tool.progress.rejected',
          run_id: this.options.runId,
          conversation_id: this.options.conversationId,
          operation_id: operationId,
          tool_name: toolName,
        });
        return;
      }
      const unit =
        typeof report.unit === 'string' && report.unit.trim()
          ? sanitizeStatusText(report.unit.trim(), 24)
          : undefined;
      normalizedProgress = {
        current,
        total,
        ...(unit ? { unit } : {}),
      };
    }
    const key = `${operationId}:${safeMessage}:${normalizedProgress?.current ?? ''}:${normalizedProgress?.total ?? ''}:${normalizedProgress?.unit ?? ''}`;
    if (key === this.lastProgressKey) return;
    this.lastProgressKey = key;
    this.status(meta.phase, safeMessage, 'running', {
      toolCallId: operationId,
      operationId,
      ...(normalizedProgress ? { progress: normalizedProgress } : {}),
    });
  }

  startOperation(operationId: string, toolName: string): void {
    this.toolStart(operationId, toolName);
  }

  finishOperation(
    operationId: string,
    toolName: string,
    success: boolean,
    durationMs?: number,
  ): void {
    this.toolFinish(operationId, toolName, success, durationMs);
  }

  private finishActiveOperations(state: 'completed' | 'failed' | 'cancelled'): void {
    if (!this.activeOperations.size) return;
    const active = Array.from(this.activeOperations.entries());
    this.activeOperations.clear();
    for (const [operationId, operation] of active) {
      const meta = getToolStatus(operation.toolName);
      const text = statusEventText(
        meta.phase,
        state === 'completed' ? 'completed' : state === 'failed' ? 'failed' : 'cancelled',
        operation.toolName,
      );
      const event: AgentToolEvent = {
        type: 'tool',
        event_id: '',
        runId: this.options.runId,
        conversationId: this.options.conversationId,
        tool_id: operationId,
        operation_id: operationId,
        tool_name: operation.toolName,
        display_name: meta.displayName,
        phase: meta.phase,
        text,
        state,
        timestamp: '',
        duration_ms: Math.max(0, Date.now() - operation.startedAt),
      };
      this.dispatch(event);
      logger.info('Agent tool execution terminated', {
        event:
          state === 'completed'
            ? 'agent.tool.completed'
            : state === 'failed'
              ? 'agent.tool.failed'
              : 'agent.tool.cancelled',
        run_id: this.options.runId,
        conversation_id: this.options.conversationId,
        tool_name: operation.toolName,
        tool_call_id: operationId,
      });
    }
  }

  private toolStart(toolCallId: string, toolName: string): void {
    if (this.terminal) return;
    const meta = getToolStatus(toolName);
    this.activeOperations.set(toolCallId, { toolName, startedAt: Date.now() });
    const event: AgentToolEvent = {
      type: 'tool',
      event_id: '',
      runId: this.options.runId,
      conversationId: this.options.conversationId,
      tool_id: toolCallId,
      operation_id: toolCallId,
      tool_name: toolName,
      display_name: meta.displayName,
      phase: meta.phase,
      text: meta.label,
      state: 'running',
      timestamp: '',
    };
    this.dispatch(event);
    this.status(meta.phase, meta.label, 'running', {
      toolCallId,
      operationId: toolCallId,
    });
    logger.info('Agent tool execution started', {
      event: 'agent.tool.started',
      run_id: this.options.runId,
      conversation_id: this.options.conversationId,
      tool_name: toolName,
      tool_call_id: toolCallId,
    });
  }

  private toolFinish(
    toolCallId: string,
    toolName: string,
    success: boolean,
    durationMs?: number,
  ): void {
    if (this.terminal) return;
    this.activeOperations.delete(toolCallId);
    const meta = getToolStatus(toolName);
    const state = success ? 'completed' : 'failed';
    const text = statusEventText(meta.phase, state, toolName);
    const event: AgentToolEvent = {
      type: 'tool',
      event_id: '',
      runId: this.options.runId,
      conversationId: this.options.conversationId,
      tool_id: toolCallId,
      operation_id: toolCallId,
      tool_name: toolName,
      display_name: meta.displayName,
      phase: meta.phase,
      text,
      state,
      timestamp: '',
      ...(typeof durationMs === 'number' ? { duration_ms: durationMs } : {}),
    };
    this.dispatch(event);
    this.status(meta.phase, text, state, {
      toolCallId,
      operationId: toolCallId,
    });
    const logFields = {
      event: success ? 'agent.tool.completed' : 'agent.tool.failed',
      run_id: this.options.runId,
      conversation_id: this.options.conversationId,
      tool_name: toolName,
      tool_call_id: toolCallId,
      duration_ms: typeof durationMs === 'number' ? durationMs : undefined,
    };
    if (success) logger.info('Agent tool execution completed', logFields);
    else logger.warn('Agent tool execution failed', logFields);
  }

  content(delta: string, replace?: boolean): void {
    if (this.terminal) return;
    const event: AgentContentEvent = {
      type: 'content',
      event_id: '',
      runId: this.options.runId,
      conversationId: this.options.conversationId,
      delta,
      ...(replace ? { replace: true } : {}),
      timestamp: '',
    };
    this.dispatch(event);
  }

  done(messageId: string): void {
    if (this.terminal) return;
    const event: AgentDoneEvent = {
      type: 'done',
      event_id: '',
      runId: this.options.runId,
      conversationId: this.options.conversationId,
      message_id: messageId,
      timestamp: '',
    };
    this.dispatch(event);
  }

  error(code: string, message: string, statusCode?: number): void {
    this.finishActiveOperations('failed');
    const event: AgentErrorEvent = {
      type: 'error',
      event_id: this.nextEventId(),
      runId: this.options.runId,
      conversationId: this.options.conversationId,
      code,
      message: sanitizeStatusText(message, 160),
      ...(statusCode ? { statusCode } : {}),
      timestamp: new Date().toISOString(),
      sequence: ++this.sequence,
    };
    this.terminal = true;
    this.dispatch(event);
  }

  forward(event: ForwardableEvent): void {
    if (this.terminal) return;
    if (isNewProtocolEvent(event)) {
      this.dispatch(event as AgentStreamEvent);
      return;
    }
    switch (event.type) {
      case 'run_started': {
        if (this.started) return;
        this.started = true;
        this.dispatchLegacy(event);
        logger.info('Agent execution started', {
          event: 'agent.run.started',
          run_id: this.options.runId,
          conversation_id: this.options.conversationId,
        });
        return;
      }
      case 'progress': {
        // Legacy progress only relays the workflow's own label. Typed status
        // narration is emitted by the actual tool/operation lifecycle.
        this.dispatchProgress(event);
        return;
      }
      case 'tool_call_started': {
        this.toolStart(event.toolCallId, event.name);
        this.dispatchLegacy(event);
        return;
      }
      case 'tool_call_finished': {
        this.toolFinish(event.toolCallId, event.name, event.success, event.durationMs);
        this.dispatchLegacy(event);
        return;
      }
      case 'assistant_delta': {
        this.content(event.delta, event.replace);
        this.dispatchLegacy(event);
        return;
      }
      case 'assistant_completed': {
        logger.info('Agent response completed', {
          event: 'agent.response.completed',
          run_id: this.options.runId,
          conversation_id: this.options.conversationId,
          message_id: event.message.id,
        });
        this.dispatchLegacy(event);
        this.done(event.message.id);
        return;
      }
      case 'run_failed': {
        logger.error('Agent execution failed', {
          event: 'agent.run.failed',
          run_id: this.options.runId,
          conversation_id: this.options.conversationId,
          error_code: 'AGENT_EXECUTION_ERROR',
        });
        this.finishActiveOperations('failed');
        this.status('error', event.error || 'Unable to complete the request', 'failed');
        const failure: AgentErrorEvent = {
          type: 'error',
          event_id: this.nextEventId(),
          runId: event.runId,
          conversationId: this.options.conversationId,
          code: 'AGENT_EXECUTION_ERROR',
          message: sanitizeStatusText(event.error || 'The operation could not be completed.', 160),
          timestamp: new Date().toISOString(),
          sequence: ++this.sequence,
        };
        this.terminal = true;
        this.dispatch(failure);
        this.dispatchLegacy(event);
        return;
      }
      case 'run_cancelled': {
        logger.info('Agent execution cancelled', {
          event: 'agent.run.cancelled',
          run_id: this.options.runId,
          conversation_id: this.options.conversationId,
        });
        this.finishActiveOperations('cancelled');
        this.status('cancel', 'Stopped', 'cancelled');
        this.dispatchLegacy(event);
        return;
      }
      case 'error': {
        // Legacy untyped error events from stream controllers.
        this.finishActiveOperations('failed');
        const failure: AgentErrorEvent = {
          type: 'error',
          event_id: this.nextEventId(),
          runId: this.options.runId,
          conversationId: this.options.conversationId,
          code: 'AGENT_EXECUTION_ERROR',
          message: sanitizeStatusText(
            event.message || 'The operation could not be completed.',
            160,
          ),
          timestamp: new Date().toISOString(),
          sequence: ++this.sequence,
        };
        this.terminal = true;
        this.dispatch(failure);
        return;
      }
      default:
        return;
    }
  }
}

interface HubSubscriber {
  onEvent: (event: AgentStreamEvent) => void;
  onClose: () => void;
}

interface RunChannel {
  userId: string;
  conversationId: string;
  events: AgentStreamEvent[];
  subscribers: Set<HubSubscriber>;
  closed: boolean;
  closeTimer?: ReturnType<typeof setTimeout>;
}

class AgentRunHub {
  private readonly channels = new Map<string, RunChannel>();

  register(runId: string, userId: string, conversationId: string): void {
    const existing = this.channels.get(runId);
    if (existing?.closeTimer) clearTimeout(existing.closeTimer);
    this.channels.set(runId, {
      userId,
      conversationId,
      events: [],
      subscribers: existing?.subscribers ?? new Set(),
      closed: false,
    });
  }

  publish(runId: string, event: AgentStreamEvent): void {
    const channel = this.channels.get(runId);
    if (!channel) return;
    channel.events.push(event);
    if (channel.events.length > 2000) channel.events.splice(0, channel.events.length - 2000);
    for (const subscriber of Array.from(channel.subscribers)) {
      try {
        subscriber.onEvent(event);
      } catch {
        channel.subscribers.delete(subscriber);
      }
    }
    if (isTerminalEvent(event)) {
      channel.closed = true;
      for (const subscriber of Array.from(channel.subscribers)) {
        channel.subscribers.delete(subscriber);
        try {
          subscriber.onClose();
        } catch {
          // ignore dead subscriber
        }
      }
      channel.closeTimer = setTimeout(() => {
        const current = this.channels.get(runId);
        if (current === channel && current.closed) this.channels.delete(runId);
      }, 60_000);
      channel.closeTimer.unref?.();
    }
  }

  has(runId: string, userId: string): boolean {
    const channel = this.channels.get(runId);
    return Boolean(channel && channel.userId === userId);
  }

  subscribe(
    runId: string,
    userId: string,
    lastEventId: string | undefined,
    onEvent: (event: AgentStreamEvent) => void,
    onClose: () => void,
  ): (() => void) | null {
    const channel = this.channels.get(runId);
    if (!channel || channel.userId !== userId) return null;
    const startIndex = lastEventId
      ? channel.events.findIndex((event) => eventIdOf(event) === lastEventId) + 1
      : 0;
    const from = startIndex < 0 ? 0 : startIndex;
    for (let index = from; index < channel.events.length; index += 1) {
      const event = channel.events[index]!;
      try {
        onEvent(event);
      } catch {
        return () => undefined;
      }
    }
    if (channel.closed) {
      onClose();
      return () => undefined;
    }
    const subscriber: HubSubscriber = { onEvent, onClose };
    channel.subscribers.add(subscriber);
    return () => {
      channel.subscribers.delete(subscriber);
    };
  }
}

export const agentRunHub = new AgentRunHub();
export { eventIdOf, isTerminalEvent };
