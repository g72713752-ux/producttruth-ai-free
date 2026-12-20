import type { StructuredLogger } from '@producttruth/logger';
import type { BrowserManager } from '@producttruth/hermes-browser';

export interface CleanupResult {
  supervisorStopAttempted: boolean;
  supervisorStopped: boolean;
  browserCloseAttempted: boolean;
  browserClosed: boolean;
  errors: string[];
}

export class BrowserCleanupManager {
  static async closeSessionResources(params: {
    browserManager: BrowserManager;
    ownerId: string;
    sessionName: string;
    reason?: string;
    logger?: StructuredLogger;
  }): Promise<CleanupResult> {
    const errors: string[] = [];
    const session = params.browserManager.getSessionForOwner(params.ownerId, params.sessionName);
    const supervisorStopAttempted = Boolean(session);
    const browserCloseAttempted = Boolean(session);
    let supervisorStopped = false;
    let browserClosed = false;

    if (session) {
      try {
        await session.supervisor.stop();
        supervisorStopped = true;
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        errors.push(`supervisor.stop(): ${msg}`);
        params.logger?.warn('Failed stopping CDP supervisor during cleanup', {
          scraping_job_id: params.ownerId,
          errorMessage: msg,
        });
      }

      try {
        browserClosed = await params.browserManager.closeSession(
          params.ownerId,
          params.sessionName,
          params.reason,
        );
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        errors.push(`browserManager.closeSession(): ${msg}`);
        params.logger?.warn('Failed closing Hermes browser session during cleanup', {
          scraping_job_id: params.ownerId,
          errorMessage: msg,
        });
      }
    }

    return {
      supervisorStopAttempted,
      supervisorStopped,
      browserCloseAttempted,
      browserClosed,
      errors,
    };
  }
}
