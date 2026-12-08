import type { Stagehand, StagehandBrowser } from '@browserbasehq/stagehand';
import type { StructuredLogger } from '@producttruth/logger';

export interface CleanupResult {
  stagehandCloseAttempted: boolean;
  stagehandClosed: boolean;
  browserCloseAttempted: boolean;
  browserClosed: boolean;
  errors: string[];
}

export class BrowserCleanupManager {
  static async closeSessionResources(params: {
    stagehand?: Stagehand | null;
    browser?: StagehandBrowser | null;
    logger?: StructuredLogger;
    sessionId?: string;
  }): Promise<CleanupResult> {
    const errors: string[] = [];
    const stagehandCloseAttempted = Boolean(params.stagehand);
    let stagehandClosed = false;
    const browserCloseAttempted = Boolean(params.browser);
    let browserClosed = false;

    if (params.stagehand) {
      try {
        await params.stagehand.close();
        stagehandClosed = true;
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        errors.push(`stagehand.close(): ${msg}`);
        params.logger?.warn('Failed closing Stagehand instance during cleanup', {
          browser_session_id: params.sessionId,
          errorMessage: msg,
        });
      }
    }

    if (params.browser) {
      try {
        if (!params.browser.closed) {
          await params.browser.close();
        }
        browserClosed = true;
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        errors.push(`browser.close(): ${msg}`);
        params.logger?.warn('Failed closing StagehandBrowser during cleanup', {
          browser_session_id: params.sessionId,
          errorMessage: msg,
        });
      }
    }

    return {
      stagehandCloseAttempted,
      stagehandClosed,
      browserCloseAttempted,
      browserClosed,
      errors,
    };
  }
}
