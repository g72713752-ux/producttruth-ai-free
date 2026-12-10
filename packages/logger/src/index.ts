import pino, { type Logger as PinoLogger } from 'pino';

export interface LogContext {
  request_id?: string;
  correlation_id?: string;
  job_id?: string;
  user_id?: string;
  marketplace?: string;
  provider?: string;
  stage?: string;
  error_code?: string;
  duration_ms?: number;
  [key: string]: unknown;
}

export interface StructuredLogger {
  info(message: string, context?: LogContext): void;
  warn(message: string, context?: LogContext): void;
  error(message: string, context?: LogContext): void;
  debug(message: string, context?: LogContext): void;
  child(bindings: LogContext): StructuredLogger;
}

const REDACTED_KEYS = [
  'authorization',
  'headers.authorization',
  'apiKey',
  'api_key',
  'apifyToken',
  'apify_token',
  'secret',
  'password',
  'token',
  'SUPABASE_SECRET_KEY',
  'APIFY_API_KEY',
  'APIFY_API_TOKEN',
  'OPENAI_API_KEY',
  'GEMINI_API_KEY',
  'MEM0_API_KEY',
  'MEM0_LLM_API_KEY',
  'MEM0_EMBEDDER_API_KEY',
  'mem0ApiKey',
  'mem0_api_key',
  'CREDENTIALS_ENCRYPTION_KEY',
  '*.apiKey',
  '*.token',
  '*.secret',
  '*.password',
];

function wrapPino(instance: PinoLogger): StructuredLogger {
  return {
    info(message: string, context: LogContext = {}) {
      instance.info(context, message);
    },
    warn(message: string, context: LogContext = {}) {
      instance.warn(context, message);
    },
    error(message: string, context: LogContext = {}) {
      instance.error(context, message);
    },
    debug(message: string, context: LogContext = {}) {
      instance.debug(context, message);
    },
    child(bindings: LogContext) {
      return wrapPino(instance.child(bindings));
    },
  };
}

export function createLogger(options: {
  service: string;
  environment?: string;
  level?: string;
}): StructuredLogger {
  const instance = pino({
    level: options.level ?? process.env.LOG_LEVEL ?? 'info',
    base: {
      service: options.service,
      environment: options.environment ?? process.env.APP_ENV ?? 'local',
    },
    timestamp: pino.stdTimeFunctions.isoTime,
    redact: {
      paths: REDACTED_KEYS,
      censor: '[REDACTED]',
    },
  });

  return wrapPino(instance);
}

export * from './metrics.js';
