import { spawn } from 'node:child_process';
import { accessSync, constants as fsConstants } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, isAbsolute, join, resolve } from 'node:path';

export const AGENT_REACH_CHANNELS = [
  'github',
  'youtube',
  'web',
  'reddit',
  'linkedin',
  'twitter',
  'facebook',
  'instagram',
] as const;

export type AgentReachChannel = (typeof AGENT_REACH_CHANNELS)[number];

// Channels the Trust Agent must never invoke, even if they are installed in the CLI.
export const AGENT_REACH_BLOCKED_CHANNELS = [
  'xiaohongshu',
  'bilibili',
  'boss',
  'v2ex',
  'xueqiu',
  'xiaoyuzhou',
] as const;

export type AgentReachBlockedChannel = (typeof AGENT_REACH_BLOCKED_CHANNELS)[number];

export const AGENT_REACH_ACTION_LIST = [
  'search',
  'read',
  'subtitle',
  'transcribe',
  'subreddit',
  'jobs',
  'profile',
  'tweets',
  'thread',
  'posts',
] as const;

export type AgentReachAction = (typeof AGENT_REACH_ACTION_LIST)[number];

export const AGENT_REACH_CHANNEL_ACTIONS: Record<AgentReachChannel, readonly AgentReachAction[]> = {
  github: ['search', 'read'],
  youtube: ['read', 'search', 'subtitle', 'transcribe'],
  web: ['search', 'read'],
  reddit: ['search', 'read', 'subreddit'],
  linkedin: ['jobs', 'read'],
  twitter: ['search', 'profile', 'tweets', 'thread'],
  facebook: ['search', 'profile'],
  instagram: ['search', 'profile', 'posts'],
};

// Agent Reach documents a public-web route only for these channel/action pairs.
const AGENT_REACH_PUBLIC_WEB_ACTIONS: Partial<
  Record<AgentReachChannel, readonly AgentReachAction[]>
> = {
  reddit: ['search', 'read'],
  linkedin: ['jobs', 'read'],
  twitter: ['search'],
  facebook: ['search'],
};

const PUBLIC_WEB_FALLBACK_ERROR_CODES = new Set([
  'NEED_LOGIN',
  'PLATFORM_BLOCKED',
  'UPSTREAM_BROKEN',
]);

export interface AgentReachError {
  code: string;
  message: string;
  hint?: string;
}

export interface AgentReachExecutionResult {
  schema_version: number;
  ok: boolean;
  channel: string;
  action: string;
  backend: string | null;
  items: unknown[];
  meta: Record<string, unknown>;
  error: AgentReachError | null;
}

export interface RunAgentReachOptions {
  bin?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
  env?: NodeJS.ProcessEnv;
  binaryResolver?: (configured: string, env: NodeJS.ProcessEnv) => string | null;
}

export interface ValidatedAgentReachInput {
  channel: AgentReachChannel;
  action: AgentReachAction;
  query?: string;
  target?: string;
  location?: string;
  lang?: string;
  limit?: number;
}

type ValidationResult =
  | { ok: true; input: ValidatedAgentReachInput }
  | { ok: false; channel: string; action: string; error: AgentReachError };

const MAX_QUERY_CHARS = 1000;
const MAX_TARGET_CHARS = 2000;
const MAX_LOCATION_CHARS = 120;
const MAX_LANG_CHARS = 20;
const MAX_LIMIT = 20;
const MAX_PROCESS_OUTPUT_CHARS = 2_000_000;
const MAX_STDERR_CHARS = 100_000;
const MAX_ITEMS = 20;
const MAX_ITEM_TEXT_CHARS = 2500;
const MAX_ITEM_FIELD_CHARS = 1000;
const MAX_RAW_FIELD_CHARS = 1600;
const MAX_RESULT_CHARS = 44_000;

function errorResult(
  channel: string,
  action: string,
  error: AgentReachError,
): AgentReachExecutionResult {
  return {
    schema_version: 1,
    ok: false,
    channel,
    action,
    backend: null,
    items: [],
    meta: {},
    error,
  };
}

function isExecutableFile(path: string): boolean {
  try {
    accessSync(path, fsConstants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function findExecutableOnPath(name: string, env: NodeJS.ProcessEnv): string | null {
  const pathValue = env.PATH ?? env.Path ?? '';
  for (const dir of pathValue.split(delimiter)) {
    if (!dir) continue;
    const candidate = join(dir, name);
    if (isExecutableFile(candidate)) return candidate;
  }
  return null;
}

export function resolveAgentReachBinary(
  configured = '',
  env: NodeJS.ProcessEnv = process.env,
): string | null {
  const requested = configured.trim();
  if (requested) {
    if (requested.includes('/') || requested.includes('\\') || isAbsolute(requested)) {
      const candidate = resolve(requested);
      return isExecutableFile(candidate) ? candidate : null;
    }
    return findExecutableOnPath(requested, env);
  }

  const onPath = findExecutableOnPath('agent-reach', env);
  if (onPath) return onPath;

  const homes = new Set<string>();
  if (env.HOME) homes.add(env.HOME);
  try {
    homes.add(homedir());
  } catch {
    // Ignore unavailable OS home directory.
  }
  for (const home of homes) {
    const candidate = join(home, '.local', 'bin', 'agent-reach');
    if (isExecutableFile(candidate)) return candidate;
  }
  return null;
}

function cleanPositional(value: unknown, maxChars: number): string | null {
  if (typeof value !== 'string') return null;
  const normalized = Array.from(value)
    .map((character) => {
      const code = character.charCodeAt(0);
      return code <= 0x1f || code === 0x7f ? ' ' : character;
    })
    .join('')
    .replace(/\s+/g, ' ')
    .trim();
  if (!normalized || normalized.startsWith('-')) return null;
  if (normalized.length > maxChars) return null;
  return normalized;
}

function requiredFieldForAction(action: AgentReachAction): 'query' | 'target' | null {
  switch (action) {
    case 'search':
    case 'subreddit':
    case 'jobs':
    case 'profile':
    case 'tweets':
    case 'posts':
      return 'query';
    case 'read':
    case 'subtitle':
    case 'transcribe':
    case 'thread':
      return 'target';
    default:
      return null;
  }
}

function actionSupportsLimit(action: AgentReachAction): boolean {
  return (
    action === 'search' ||
    action === 'subreddit' ||
    action === 'jobs' ||
    action === 'tweets' ||
    action === 'posts'
  );
}

function validateAgentReachInput(raw: Record<string, unknown>): ValidationResult {
  const rawChannel = typeof raw.channel === 'string' ? raw.channel.trim().toLowerCase() : '';
  const rawAction = typeof raw.action === 'string' ? raw.action.trim().toLowerCase() : '';
  if (AGENT_REACH_BLOCKED_CHANNELS.includes(rawChannel as AgentReachBlockedChannel)) {
    return {
      ok: false,
      channel: rawChannel,
      action: rawAction,
      error: {
        code: 'BAD_INPUT',
        message: `Channel "${rawChannel}" is disabled for Trust Agent and cannot be used. Trust Agent is limited to: ${AGENT_REACH_CHANNELS.join(', ')}.`,
        hint: `Use one of: ${AGENT_REACH_CHANNELS.join(', ')}.`,
      },
    };
  }
  if (!rawChannel || !AGENT_REACH_CHANNELS.includes(rawChannel as AgentReachChannel)) {
    return {
      ok: false,
      channel: rawChannel,
      action: rawAction,
      error: {
        code: 'BAD_INPUT',
        message: `Unsupported Agent Reach channel "${rawChannel || '(missing)'}". Trust Agent is limited to: ${AGENT_REACH_CHANNELS.join(', ')}.`,
        hint: `Use one of: ${AGENT_REACH_CHANNELS.join(', ')}.`,
      },
    };
  }
  const channel = rawChannel as AgentReachChannel;
  if (!rawAction || !AGENT_REACH_CHANNEL_ACTIONS[channel].includes(rawAction as AgentReachAction)) {
    return {
      ok: false,
      channel,
      action: rawAction,
      error: {
        code: 'BAD_INPUT',
        message: `Action "${rawAction || '(missing)'}" is not available for channel "${channel}".`,
        hint: `Supported actions for ${channel}: ${AGENT_REACH_CHANNEL_ACTIONS[channel].join(', ')}.`,
      },
    };
  }
  const action = rawAction as AgentReachAction;
  const required = requiredFieldForAction(action);
  const input: ValidatedAgentReachInput = { channel, action };

  if (required === 'query') {
    const query = cleanPositional(raw.query, MAX_QUERY_CHARS);
    if (!query) {
      const fieldHint =
        action === 'subreddit'
          ? 'query must be a subreddit name without r/ (for example, python).'
          : action === 'jobs'
            ? 'query must be non-empty job keywords (for example, python developer).'
            : action === 'profile' || action === 'tweets' || action === 'posts'
              ? 'query must be a username/handle without @ (for example, nasa or OpenAI).'
              : 'query must be a non-empty search query.';
      return {
        ok: false,
        channel,
        action,
        error: {
          code: 'BAD_INPUT',
          message: `Missing or invalid query for ${channel} ${action}.`,
          hint: fieldHint,
        },
      };
    }
    input.query = query;
  }

  if (required === 'target') {
    const target = cleanPositional(raw.target, MAX_TARGET_CHARS);
    if (!target) {
      return {
        ok: false,
        channel,
        action,
        error: {
          code: 'BAD_INPUT',
          message: `Missing or invalid target for ${channel} ${action}.`,
          hint: 'target must be a supported URL or ID for the channel action (repository, video, post, job, tweet, or web page).',
        },
      };
    }
    input.target = target;
  }

  if (channel === 'linkedin' && action === 'jobs' && raw.location !== undefined) {
    const location = cleanPositional(raw.location, MAX_LOCATION_CHARS);
    if (!location) {
      return {
        ok: false,
        channel,
        action,
        error: {
          code: 'BAD_INPUT',
          message: 'Invalid location for linkedin jobs.',
          hint: 'location must be a non-empty city or country name.',
        },
      };
    }
    input.location = location;
  } else if (raw.location !== undefined) {
    return {
      ok: false,
      channel,
      action,
      error: {
        code: 'BAD_INPUT',
        message: `location is not supported for ${channel} ${action}.`,
        hint: 'Only linkedin jobs supports location.',
      },
    };
  }

  if (channel === 'youtube' && action === 'subtitle' && raw.lang !== undefined) {
    const lang = cleanPositional(raw.lang, MAX_LANG_CHARS);
    if (!lang) {
      return {
        ok: false,
        channel,
        action,
        error: {
          code: 'BAD_INPUT',
          message: 'Invalid lang for youtube subtitle.',
          hint: 'lang must be a non-empty language code such as en.',
        },
      };
    }
    input.lang = lang;
  } else if (raw.lang !== undefined) {
    return {
      ok: false,
      channel,
      action,
      error: {
        code: 'BAD_INPUT',
        message: `lang is not supported for ${channel} ${action}.`,
        hint: 'Only youtube subtitle supports lang.',
      },
    };
  }

  if (raw.limit !== undefined) {
    if (
      typeof raw.limit !== 'number' ||
      !Number.isInteger(raw.limit) ||
      raw.limit < 1 ||
      raw.limit > MAX_LIMIT
    ) {
      return {
        ok: false,
        channel,
        action,
        error: {
          code: 'BAD_INPUT',
          message: `Invalid limit for ${channel} ${action}.`,
          hint: `limit must be an integer between 1 and ${MAX_LIMIT}.`,
        },
      };
    }
    input.limit = raw.limit;
  }

  return { ok: true, input };
}

export function buildAgentReachArgv(
  input: ValidatedAgentReachInput,
  timeoutSeconds: number,
  backend?: string,
): string[] {
  const args: string[] = [input.channel, input.action];
  const required = requiredFieldForAction(input.action);
  if (required === 'query' && input.query) args.push(input.query);
  if (required === 'target' && input.target) args.push(input.target);
  if (input.channel === 'linkedin' && input.action === 'jobs' && input.location) {
    args.push('--location', input.location);
  }
  if (input.channel === 'youtube' && input.action === 'subtitle' && input.lang) {
    args.push('--lang', input.lang);
  }
  if (input.limit !== undefined && actionSupportsLimit(input.action)) {
    args.push('--limit', String(input.limit));
  }
  if (backend) args.push('--backend', backend);
  args.push('--timeout', String(Math.max(5, Math.round(timeoutSeconds))));
  return args;
}

interface ProcessResult {
  stdout: string;
  stderr: string;
  exitCode: number | null;
  error?: AgentReachError;
}

function runAgentReachProcess(
  bin: string,
  argv: string[],
  timeoutMs: number,
  signal?: AbortSignal,
  env?: NodeJS.ProcessEnv,
): Promise<ProcessResult> {
  if (signal?.aborted) {
    return Promise.resolve({
      stdout: '',
      stderr: '',
      exitCode: null,
      error: { code: 'CANCELLED', message: 'Agent Reach request was cancelled.' },
    });
  }

  return new Promise<ProcessResult>((resolvePromise) => {
    let settled = false;
    let exited = false;
    let stdout = '';
    let stderr = '';
    const handles: {
      timer?: ReturnType<typeof setTimeout>;
      abortListener?: () => void;
    } = {};
    let child: ReturnType<typeof spawn> | undefined;

    const finish = (result: ProcessResult) => {
      if (settled) return;
      settled = true;
      if (handles.timer) clearTimeout(handles.timer);
      if (handles.abortListener && signal) {
        signal.removeEventListener('abort', handles.abortListener);
      }
      if (child && !exited) {
        try {
          child.kill('SIGTERM');
        } catch {
          // Process may already be gone.
        }
      }
      resolvePromise(result);
    };

    try {
      child = spawn(bin, argv, {
        stdio: ['ignore', 'pipe', 'pipe'],
        env: { ...process.env, ...env, NO_COLOR: '1' },
        windowsHide: true,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      resolvePromise({
        stdout: '',
        stderr: '',
        exitCode: null,
        error: {
          code: 'NEED_SETUP',
          message: 'Agent Reach CLI could not be started.',
          hint: message || 'Check AGENT_REACH_BIN and run scripts/setup-agent-reach.sh.',
        },
      });
      return;
    }

    handles.timer = setTimeout(() => {
      finish({
        stdout,
        stderr,
        exitCode: null,
        error: {
          code: 'TIMEOUT',
          message: `Agent Reach did not finish within ${Math.ceil(timeoutMs / 1000)}s.`,
          hint: 'Try a narrower request or increase AGENT_REACH_TIMEOUT_MS.',
        },
      });
    }, timeoutMs);

    handles.abortListener = () => {
      finish({
        stdout,
        stderr,
        exitCode: null,
        error: { code: 'CANCELLED', message: 'Agent Reach request was cancelled.' },
      });
    };
    signal?.addEventListener('abort', handles.abortListener, { once: true });

    child.stdout?.on('data', (chunk: Buffer | string) => {
      if (settled) return;
      stdout += chunk.toString();
      if (stdout.length > MAX_PROCESS_OUTPUT_CHARS) {
        finish({
          stdout,
          stderr,
          exitCode: null,
          error: {
            code: 'UPSTREAM_BROKEN',
            message: 'Agent Reach returned more output than EMPIRIC can safely process.',
          },
        });
      }
    });
    child.stderr?.on('data', (chunk: Buffer | string) => {
      if (settled || stderr.length >= MAX_STDERR_CHARS) return;
      stderr += chunk.toString().slice(0, MAX_STDERR_CHARS - stderr.length);
    });
    child.on('error', (error: Error & { code?: string }) => {
      finish({
        stdout,
        stderr,
        exitCode: null,
        error: {
          code: error.code === 'ENOENT' ? 'NEED_SETUP' : 'UPSTREAM_BROKEN',
          message:
            error.code === 'ENOENT'
              ? 'Agent Reach CLI is not installed or not executable.'
              : 'Agent Reach CLI failed to start.',
          hint:
            error.code === 'ENOENT'
              ? 'Run scripts/setup-agent-reach.sh or set AGENT_REACH_BIN to the agent-reach executable.'
              : error.message,
        },
      });
    });
    child.on('close', (code) => {
      exited = true;
      finish({ stdout, stderr, exitCode: code });
    });
  });
}

function parseEnvelope(
  stdout: string,
  stderr: string,
  exitCode: number | null,
): { ok: true; envelope: Record<string, unknown> } | { ok: false; error: AgentReachError } {
  const trimmed = stdout.trim();
  const candidates: string[] = [];
  if (trimmed) {
    candidates.push(trimmed);
    const lines = trimmed
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
    for (let index = lines.length - 1; index >= 0; index -= 1) {
      const line = lines[index];
      if (line?.startsWith('{')) {
        candidates.push(line);
        break;
      }
    }
  }
  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return { ok: true, envelope: parsed as Record<string, unknown> };
      }
    } catch {
      // Try the next candidate.
    }
  }
  const detail = (stderr.trim() || trimmed).replace(/\s+/g, ' ').slice(0, 300);
  return {
    ok: false,
    error: {
      code: 'UPSTREAM_BROKEN',
      message: `Agent Reach returned unreadable output (exit ${exitCode ?? 'unknown'}).`,
      hint: detail || 'Run `agent-reach doctor --text` to diagnose the installation.',
    },
  };
}

function truncateText(value: string, maxChars: number): string {
  return value.length > maxChars ? `${value.slice(0, maxChars)}…` : value;
}

function compactValue(value: unknown, depth = 0): unknown {
  if (typeof value === 'string') return truncateText(value, MAX_ITEM_FIELD_CHARS);
  if (typeof value === 'number' || typeof value === 'boolean' || value === null) return value;
  if (Array.isArray(value)) {
    if (depth >= 3) return value.slice(0, 20).map((entry) => String(entry));
    return value.slice(0, 20).map((entry) => compactValue(entry, depth + 1));
  }
  if (typeof value === 'object') {
    if (depth >= 3) return '[object]';
    const output: Record<string, unknown> = {};
    let count = 0;
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      if (count >= 30) break;
      output[key] = compactValue(entry, depth + 1);
      count += 1;
    }
    return output;
  }
  return null;
}

function compactItem(item: unknown): unknown {
  if (!item || typeof item !== 'object' || Array.isArray(item)) return compactValue(item);
  const source = item as Record<string, unknown>;
  const output: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(source)) {
    if (key === 'raw') continue;
    if (typeof value === 'string') {
      output[key] = truncateText(
        value,
        key === 'text' ? MAX_ITEM_TEXT_CHARS : MAX_ITEM_FIELD_CHARS,
      );
    } else {
      output[key] = compactValue(value);
    }
  }
  if (source.raw !== undefined) {
    const raw = compactValue(source.raw);
    const serialized = JSON.stringify(raw) ?? '';
    if (serialized.length <= MAX_RAW_FIELD_CHARS) output.raw = raw;
  }
  return output;
}

function compactMeta(meta: Record<string, unknown>): Record<string, unknown> {
  const output: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(meta)) {
    output[key] = typeof value === 'string' ? truncateText(value, 500) : compactValue(value);
  }
  return output;
}

function normalizeEnvelope(
  input: ValidatedAgentReachInput,
  envelope: Record<string, unknown>,
): AgentReachExecutionResult {
  if (typeof envelope.ok !== 'boolean') {
    return errorResult(input.channel, input.action, {
      code: 'UPSTREAM_BROKEN',
      message: 'Agent Reach returned an unexpected response envelope.',
      hint: 'Run `agent-reach doctor --text` to diagnose the installation.',
    });
  }
  const ok = envelope.ok;
  let error: AgentReachError | null = null;
  if (!ok) {
    const rawError =
      envelope.error && typeof envelope.error === 'object' && !Array.isArray(envelope.error)
        ? (envelope.error as Record<string, unknown>)
        : {};
    error = {
      code: typeof rawError.code === 'string' && rawError.code ? rawError.code : 'UPSTREAM_BROKEN',
      message:
        typeof rawError.message === 'string' && rawError.message
          ? rawError.message
          : 'Agent Reach request failed.',
      ...(typeof rawError.hint === 'string' && rawError.hint ? { hint: rawError.hint } : {}),
    };
  }
  return {
    schema_version: 1,
    ok,
    channel: input.channel,
    action: input.action,
    backend: typeof envelope.backend === 'string' ? envelope.backend : null,
    items: Array.isArray(envelope.items) ? envelope.items.slice(0, MAX_ITEMS).map(compactItem) : [],
    meta:
      envelope.meta && typeof envelope.meta === 'object' && !Array.isArray(envelope.meta)
        ? compactMeta(envelope.meta as Record<string, unknown>)
        : {},
    error,
  };
}

export async function executeAgentReach(
  rawInput: Record<string, unknown>,
  options: RunAgentReachOptions = {},
): Promise<AgentReachExecutionResult> {
  const validation = validateAgentReachInput(rawInput);
  if (!validation.ok) {
    return errorResult(validation.channel, validation.action, validation.error);
  }
  const { input } = validation;
  const env = options.env ?? process.env;
  const bin = options.binaryResolver
    ? options.binaryResolver(options.bin ?? '', env)
    : resolveAgentReachBinary(options.bin ?? '', env);
  if (!bin) {
    return errorResult(input.channel, input.action, {
      code: 'NEED_SETUP',
      message: 'Agent Reach CLI is not installed or not executable.',
      hint: 'Run scripts/setup-agent-reach.sh or set AGENT_REACH_BIN to the agent-reach executable.',
    });
  }

  const timeoutMs = Math.max(50, options.timeoutMs ?? 90_000);
  const startedAt = Date.now();

  const invoke = async (backend?: string, budgetMs = timeoutMs) => {
    const cliTimeoutSeconds = Math.max(5, Math.min(300, Math.floor(budgetMs / 1000) - 2));
    const argv = buildAgentReachArgv(input, cliTimeoutSeconds, backend);
    const processResult = await runAgentReachProcess(bin, argv, budgetMs, options.signal, env);
    if (processResult.error) {
      return errorResult(input.channel, input.action, processResult.error);
    }
    const parsed = parseEnvelope(
      processResult.stdout,
      processResult.stderr,
      processResult.exitCode,
    );
    if (!parsed.ok) {
      return errorResult(input.channel, input.action, parsed.error);
    }
    let result = normalizeEnvelope(input, parsed.envelope);
    if (JSON.stringify(result).length > MAX_RESULT_CHARS) {
      result = {
        ...result,
        items: result.items.map((item) => {
          if (!item || typeof item !== 'object' || Array.isArray(item)) return item;
          const copy = { ...(item as Record<string, unknown>) };
          delete copy.raw;
          if (typeof copy.text === 'string') copy.text = truncateText(copy.text, 800);
          return copy;
        }),
      };
    }
    return result;
  };

  const result = await invoke();
  const publicWebActions = AGENT_REACH_PUBLIC_WEB_ACTIONS[input.channel];
  const canFallbackToPublicWeb =
    !result.ok &&
    Boolean(result.error && PUBLIC_WEB_FALLBACK_ERROR_CODES.has(result.error.code)) &&
    Boolean(publicWebActions?.includes(input.action));
  if (canFallbackToPublicWeb) {
    const remainingMs = timeoutMs - (Date.now() - startedAt);
    if (remainingMs >= 3_000 && !options.signal?.aborted) {
      const fallback = await invoke('public-web', remainingMs);
      if (fallback.ok) {
        return {
          ...fallback,
          meta: {
            ...fallback.meta,
            fallback: {
              backend: 'public-web',
              fromError: result.error,
              note: 'Public web results are an approximation, not exhaustive site-native data.',
            },
          },
        };
      }
    }
  }
  return result;
}
