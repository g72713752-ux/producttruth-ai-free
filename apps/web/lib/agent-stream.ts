import type { AgentStreamEnvelope } from './agent-activity';

export interface ParsedSse {
  events: AgentStreamEnvelope[];
  rest: string;
}

const NEW_PROTOCOL_TYPES = new Set(['status', 'tool', 'content', 'done']);
const LEGACY_DUPLICATE_TYPES = new Set([
  'progress',
  'tool_call_started',
  'tool_call_finished',
  'assistant_delta',
]);

export function isNewProtocolEvent(event: AgentStreamEnvelope): boolean {
  return NEW_PROTOCOL_TYPES.has(event.type) || (event.type === 'error' && Boolean(event.event_id));
}

export function parseSseBuffer(buffer: string, chunk: string): ParsedSse {
  const combined = buffer + chunk;
  const blocks = combined.split(/\r?\n\r?\n/);
  const rest = blocks.pop() ?? '';
  const events: AgentStreamEnvelope[] = [];
  for (const block of blocks) {
    const dataLines: string[] = [];
    for (const line of block.split(/\r?\n/)) {
      if (line.startsWith(':')) continue;
      if (line.startsWith('data:')) dataLines.push(line.slice(5).trimStart());
    }
    if (dataLines.length === 0) continue;
    try {
      const parsed = JSON.parse(dataLines.join('\n')) as unknown;
      if (
        parsed &&
        typeof parsed === 'object' &&
        typeof (parsed as { type?: unknown }).type === 'string'
      ) {
        events.push(parsed as AgentStreamEnvelope);
      }
    } catch {
      // Ignore malformed SSE payloads instead of crashing the stream.
    }
  }
  return { events, rest };
}

export class AgentStreamHttpError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'AgentStreamHttpError';
  }
}

export interface AgentStreamCallbacks {
  onEvent: (event: AgentStreamEnvelope) => void;
  onReconnecting?: (attempt: number) => void;
  onReconnected?: () => void;
  onInterrupted?: (message: string) => void;
}

export interface StreamAgentOptions extends AgentStreamCallbacks {
  baseUrl: string;
  payload: unknown;
  csrfToken: string;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
  maxReconnectAttempts?: number;
  reconnectDelayMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

export interface StreamAgentResult {
  runId: string | null;
  lastEventId: string | null;
  completed: boolean;
  cancelled: boolean;
  aborted: boolean;
  errorMessage: string | null;
  errorStatusCode?: number;
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function isTerminalType(type: string): boolean {
  return ['done', 'assistant_completed', 'run_failed', 'run_cancelled', 'error'].includes(type);
}

async function consumeSseResponse(
  response: Response,
  state: {
    runId: string | null;
    lastEventId: string | null;
    completed: boolean;
    cancelled: boolean;
    errorMessage: string | null;
    errorStatusCode?: number;
    sawNewProtocol: boolean;
  },
  callbacks: AgentStreamCallbacks,
): Promise<void> {
  if (!response.body) throw new AgentStreamHttpError(502, 'Stream response had no body.');
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  while (true) {
    const part = await reader.read();
    if (part.done) break;
    const parsed = parseSseBuffer(buffer, part.value);
    buffer = parsed.rest;
    for (const event of parsed.events) {
      if (typeof event.runId === 'string' && event.runId) state.runId = event.runId;
      if (typeof event.event_id === 'string' && event.event_id) state.lastEventId = event.event_id;
      if (isNewProtocolEvent(event)) state.sawNewProtocol = true;
      if (
        state.sawNewProtocol &&
        (LEGACY_DUPLICATE_TYPES.has(event.type) ||
          event.type === 'assistant_completed' ||
          event.type === 'run_failed' ||
          event.type === 'run_cancelled')
      ) {
        if (isTerminalType(event.type)) {
          if (event.type === 'assistant_completed' || event.type === 'run_cancelled') {
            state.completed = event.type === 'assistant_completed';
            state.cancelled = event.type === 'run_cancelled';
          } else if (event.type === 'run_failed') {
            const message =
              typeof event.error === 'string'
                ? event.error
                : 'The operation could not be completed.';
            state.errorMessage = message;
            callbacks.onEvent({ type: 'error', message });
          }
        }
        continue;
      }
      if (event.type === 'error') {
        state.errorMessage =
          typeof event.message === 'string'
            ? event.message
            : 'The operation could not be completed.';
        state.errorStatusCode = typeof event.statusCode === 'number' ? event.statusCode : undefined;
      }
      callbacks.onEvent(event);
      if (event.type === 'done' || event.type === 'assistant_completed') {
        state.completed = true;
        state.cancelled = false;
      } else if (event.type === 'run_cancelled') {
        state.cancelled = true;
        state.completed = false;
      } else if (event.type === 'run_failed' || event.type === 'error') {
        state.errorMessage =
          typeof event.message === 'string'
            ? event.message
            : typeof event.error === 'string'
              ? event.error
              : 'The operation could not be completed.';
      }
    }
  }
}

export async function streamAgentRequest(options: StreamAgentOptions): Promise<StreamAgentResult> {
  const fetchImpl = options.fetchImpl ?? fetch.bind(globalThis);
  const sleep = options.sleep ?? defaultSleep;
  const maxReconnectAttempts = options.maxReconnectAttempts ?? 5;
  const reconnectDelayMs = options.reconnectDelayMs ?? 500;
  const state: {
    runId: string | null;
    lastEventId: string | null;
    completed: boolean;
    cancelled: boolean;
    errorMessage: string | null;
    errorStatusCode?: number;
    sawNewProtocol: boolean;
  } = {
    runId: null,
    lastEventId: null,
    completed: false,
    cancelled: false,
    errorMessage: null,
    sawNewProtocol: false,
  };

  let response: Response;
  try {
    response = await fetchImpl(`${options.baseUrl}/assistant/ask/stream`, {
      method: 'POST',
      credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
        'x-csrf-token': options.csrfToken,
      },
      body: JSON.stringify(options.payload),
      signal: options.signal,
    });
  } catch (error) {
    if (options.signal?.aborted) {
      return {
        runId: null,
        lastEventId: null,
        completed: false,
        cancelled: true,
        aborted: true,
        errorMessage: null,
      };
    }
    throw error;
  }
  if (!response.ok) {
    if (response.status === 400)
      throw new AgentStreamHttpError(
        400,
        'Check the question or file, and remove any sensitive details.',
      );
    if (response.status === 401)
      throw new AgentStreamHttpError(401, 'Session expired. Please sign in again.');
    throw new AgentStreamHttpError(response.status, 'Check the message or attachment and retry.');
  }
  try {
    await consumeSseResponse(response, state, options);
  } catch (error) {
    if (options.signal?.aborted) {
      return {
        runId: state.runId,
        lastEventId: state.lastEventId,
        completed: false,
        cancelled: true,
        aborted: true,
        errorMessage: null,
      };
    }
    // Connection dropped: fall through to resumable GET stream when runId is known.
    if (!state.runId) throw error;
  }

  let attempt = 0;
  while (
    !state.completed &&
    !state.cancelled &&
    !state.errorMessage &&
    state.runId &&
    attempt < maxReconnectAttempts
  ) {
    if (options.signal?.aborted) {
      return {
        runId: state.runId,
        lastEventId: state.lastEventId,
        completed: false,
        cancelled: true,
        aborted: true,
        errorMessage: null,
      };
    }
    attempt += 1;
    options.onReconnecting?.(attempt);
    await sleep(Math.min(8000, reconnectDelayMs * 2 ** (attempt - 1)));
    try {
      const resumeUrl = `${options.baseUrl}/assistant/runs/${encodeURIComponent(state.runId)}/stream${
        state.lastEventId ? `?lastEventId=${encodeURIComponent(state.lastEventId)}` : ''
      }`;
      const resumed = await fetchImpl(resumeUrl, {
        method: 'GET',
        credentials: 'include',
        headers: {
          Accept: 'text/event-stream',
          ...(state.lastEventId ? { 'Last-Event-ID': state.lastEventId } : {}),
        },
        signal: options.signal,
      });
      if (resumed.status === 404 || resumed.status === 403) {
        state.errorMessage = 'The run is no longer available. Please retry.';
        break;
      }
      if (!resumed.ok) throw new AgentStreamHttpError(resumed.status, 'Unable to resume stream.');
      options.onReconnected?.();
      await consumeSseResponse(resumed, state, options);
    } catch (error) {
      if (options.signal?.aborted) {
        return {
          runId: state.runId,
          lastEventId: state.lastEventId,
          completed: false,
          cancelled: true,
          aborted: true,
          errorMessage: null,
        };
      }
      if (attempt >= maxReconnectAttempts) {
        state.errorMessage =
          error instanceof Error ? error.message : 'Connection interrupted. Please retry.';
        break;
      }
    }
  }

  if (!state.completed && !state.cancelled && !state.errorMessage && state.runId) {
    state.errorMessage = 'Connection interrupted. Please retry.';
    options.onInterrupted?.(state.errorMessage);
  }

  return {
    runId: state.runId,
    lastEventId: state.lastEventId,
    completed: state.completed,
    cancelled: state.cancelled,
    aborted: Boolean(options.signal?.aborted),
    errorMessage: state.errorMessage,
    errorStatusCode: state.errorStatusCode,
  };
}

export async function resumeAgentRunStream(options: {
  baseUrl: string;
  runId: string;
  lastEventId?: string | null;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
  maxReconnectAttempts?: number;
  reconnectDelayMs?: number;
  sleep?: (ms: number) => Promise<void>;
  callbacks: AgentStreamCallbacks;
}): Promise<Omit<StreamAgentResult, 'runId'> & { runId: string }> {
  const fetchImpl = options.fetchImpl ?? fetch.bind(globalThis);
  const sleep = options.sleep ?? defaultSleep;
  const maxReconnectAttempts = options.maxReconnectAttempts ?? 5;
  const reconnectDelayMs = options.reconnectDelayMs ?? 500;
  const state: {
    runId: string | null;
    lastEventId: string | null;
    completed: boolean;
    cancelled: boolean;
    errorMessage: string | null;
    sawNewProtocol: boolean;
  } = {
    runId: options.runId,
    lastEventId: options.lastEventId ?? null,
    completed: false,
    cancelled: false,
    errorMessage: null,
    sawNewProtocol: false,
  };
  let attempt = 0;
  while (
    !state.completed &&
    !state.cancelled &&
    !state.errorMessage &&
    attempt < maxReconnectAttempts
  ) {
    if (options.signal?.aborted) break;
    attempt += 1;
    if (attempt > 1) {
      options.callbacks.onReconnecting?.(attempt - 1);
      await sleep(Math.min(8000, reconnectDelayMs * 2 ** (attempt - 2)));
    }
    try {
      const url = `${options.baseUrl}/assistant/runs/${encodeURIComponent(options.runId)}/stream${
        state.lastEventId ? `?lastEventId=${encodeURIComponent(state.lastEventId)}` : ''
      }`;
      const response = await fetchImpl(url, {
        method: 'GET',
        credentials: 'include',
        headers: {
          Accept: 'text/event-stream',
          ...(state.lastEventId ? { 'Last-Event-ID': state.lastEventId } : {}),
        },
        signal: options.signal,
      });
      if (response.status === 404 || response.status === 403) {
        state.errorMessage = 'The run is no longer available.';
        break;
      }
      if (!response.ok) throw new AgentStreamHttpError(response.status, 'Unable to resume stream.');
      if (attempt > 1) options.callbacks.onReconnected?.();
      await consumeSseResponse(response, state, options.callbacks);
    } catch (error) {
      if (options.signal?.aborted) break;
      if (attempt >= maxReconnectAttempts) {
        state.errorMessage =
          error instanceof Error ? error.message : 'Connection interrupted. Please retry.';
        break;
      }
    }
  }
  if (!state.completed && !state.cancelled && !state.errorMessage) {
    state.errorMessage = 'Connection interrupted. Please retry.';
    options.callbacks.onInterrupted?.(state.errorMessage);
  }
  return {
    runId: options.runId,
    lastEventId: state.lastEventId,
    completed: state.completed,
    cancelled: state.cancelled,
    aborted: Boolean(options.signal?.aborted),
    errorMessage: state.errorMessage,
  };
}
