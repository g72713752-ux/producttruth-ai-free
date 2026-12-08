import type { Stagehand } from '@browserbasehq/stagehand';

export interface BrowserTraceSpan {
  operation: string;
  startedAt: string;
  durationMs: number;
  success: boolean;
  errorMessage?: string;
}

export async function traceBrowserOperation<T>(
  operation: string,
  fn: () => Promise<T>,
  spans: BrowserTraceSpan[],
): Promise<T> {
  const startedAt = new Date().toISOString();
  const start = Date.now();
  try {
    const result = await fn();
    spans.push({
      operation,
      startedAt,
      durationMs: Date.now() - start,
      success: true,
    });
    return result;
  } catch (error) {
    spans.push({
      operation,
      startedAt,
      durationMs: Date.now() - start,
      success: false,
      errorMessage: error instanceof Error ? error.message : String(error),
    });
    throw error;
  }
}

export async function collectStagehandSdkMetrics(stagehand: Stagehand) {
  try {
    return await stagehand.metrics();
  } catch {
    return null;
  }
}
