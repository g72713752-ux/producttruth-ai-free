import { createLogger, type StructuredLogger } from '@producttruth/logger';

export interface BrowserLogContext {
  request_id?: string;
  correlation_id?: string;
  analysis_job_id?: string;
  scraping_job_id?: string;
  browser_session_id?: string;
  marketplace?: string;
  browser_version?: string;
  adapter_version?: string;
  extraction_version?: string;
  operation?: string;
  duration_ms?: number;
  status?: string;
  error_code?: string;
  [key: string]: unknown;
}

export function createBrowserLogger(level?: string): StructuredLogger {
  return createLogger({
    service: 'worker-hermes-browser',
    level,
  });
}

export function logBrowserOperation(
  logger: StructuredLogger | undefined,
  level: 'info' | 'warn' | 'error' | 'debug',
  message: string,
  context: BrowserLogContext,
): void {
  logger?.[level](message, context);
}
