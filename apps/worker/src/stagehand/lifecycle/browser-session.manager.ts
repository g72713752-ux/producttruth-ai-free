import { randomUUID } from 'node:crypto';
import type { Page, Stagehand, StagehandBrowser } from '@browserbasehq/stagehand';
import type { StructuredLogger } from '@producttruth/logger';
import type { StagehandRuntimeConfig } from '../config/stagehand.config.js';
import type { StagehandDiagnosticCollector } from '../diagnostics/diagnostics.collector.js';
import { BrowserFactory } from '../factories/browser.factory.js';
import { StagehandFactory } from '../factories/stagehand.factory.js';
import { OutboundRequestPolicy } from '../security/outbound-request.policy.js';
import { BrowserCleanupManager } from './browser-cleanup.manager.js';
import { BrowserResourceManager } from './browser-resource.manager.js';

export type BrowserSessionLifecycleState =
  | 'CREATED'
  | 'STARTING'
  | 'READY'
  | 'NAVIGATING'
  | 'EXTRACTING'
  | 'CLOSING'
  | 'CLOSED'
  | 'FAILED'
  | 'EXPIRED';

export interface BrowserSessionMetadata {
  sessionId: string;
  scrapingJobId: string;
  browserProvider: 'local' | 'browserbase';
  providerSessionId?: string;
  state: BrowserSessionLifecycleState;
  startedAt: string;
  lastActiveAt: string;
  closedAt?: string;
  failureReason?: string;
}

export interface ManagedBrowserSession {
  metadata: BrowserSessionMetadata;
  browser: StagehandBrowser;
  stagehand: Stagehand;
  page: Page;
}

export class BrowserSessionManager {
  private readonly activeSessions = new Map<string, ManagedBrowserSession>();

  constructor(
    private readonly config: StagehandRuntimeConfig,
    private readonly resourceManager: BrowserResourceManager,
    private readonly logger?: StructuredLogger,
  ) {}

  async startSession(params: {
    scrapingJobId: string;
    allowedFixtureHost?: string;
    diagnostics?: StagehandDiagnosticCollector;
  }): Promise<ManagedBrowserSession> {
    const sessionId = randomUUID();
    const now = new Date().toISOString();
    const metadata: BrowserSessionMetadata = {
      sessionId,
      scrapingJobId: params.scrapingJobId,
      browserProvider: this.config.browserProvider,
      state: 'CREATED',
      startedAt: now,
      lastActiveAt: now,
    };
    const diag = params.diagnostics;
    diag?.setBrowserSessionStatus('CREATED');

    if (diag) {
      await diag.runStage('browser_provider_initialization', async () => {
        if (!this.config.enabled) {
          throw new Error('Stagehand runtime is disabled (STAGEHAND_ENABLED=false).');
        }
        await this.resourceManager.waitForSlot(this.config.browserStartTimeoutMs);
        return { browserProvider: this.config.browserProvider };
      });
    } else {
      await this.resourceManager.waitForSlot(this.config.browserStartTimeoutMs);
    }

    let browser: StagehandBrowser | null = null;
    let stagehand: Stagehand | null = null;

    try {
      metadata.state = 'STARTING';
      diag?.setBrowserSessionStatus('STARTING');

      browser = diag
        ? await diag.runStage('chromium_launch', () => BrowserFactory.createBrowser(this.config))
        : await BrowserFactory.createBrowser(this.config);
      metadata.providerSessionId = browser.sessionId;

      const initFn = async () => {
        stagehand = await StagehandFactory.createStagehand(browser!, this.config);
        const browserContext = stagehand.browser.context;
        await OutboundRequestPolicy.applyToContext(browserContext, params.allowedFixtureHost);
        return (await browserContext.activePage()) ?? (await browserContext.newPage());
      };

      const page = diag ? await diag.runStage('stagehand_initialization', initFn) : await initFn();

      metadata.state = 'READY';
      metadata.lastActiveAt = new Date().toISOString();
      diag?.setBrowserSessionStatus('READY');

      const session: ManagedBrowserSession = {
        metadata,
        browser,
        stagehand: stagehand!,
        page,
      };
      this.activeSessions.set(sessionId, session);
      return session;
    } catch (error) {
      metadata.state = 'FAILED';
      metadata.failureReason = error instanceof Error ? error.message : String(error);
      diag?.setBrowserSessionStatus('FAILED');

      const beforeCount = this.activeSessions.size;
      const cleanupStarted = new Date().toISOString();
      const cleanupStartMs = Date.now();
      const cleanup = await BrowserCleanupManager.closeSessionResources({
        stagehand,
        browser,
        logger: this.logger,
        sessionId,
      });
      this.resourceManager.releaseSlot();
      const afterCount = this.activeSessions.size;

      diag?.setCleanupDiagnostics({
        stagehand_close_attempted: cleanup.stagehandCloseAttempted,
        stagehand_closed: cleanup.stagehandClosed,
        browser_close_attempted: cleanup.browserCloseAttempted,
        browser_closed: cleanup.browserClosed,
        active_sessions_before_cleanup: beforeCount,
        active_sessions_after_cleanup: afterCount,
        cleanup_errors: cleanup.errors,
        orphaned_process_count: null,
      });
      diag?.markStage('browser_cleanup', cleanup.errors.length === 0 ? 'PASSED' : 'FAILED', {
        startedAt: cleanupStarted,
        durationMs: Date.now() - cleanupStartMs,
        errorCode: cleanup.errors.length > 0 ? 'CLEANUP_ERROR' : null,
        errorMessage: cleanup.errors.length > 0 ? cleanup.errors.join('; ') : null,
      });

      throw error;
    }
  }

  updateState(
    sessionId: string,
    state: BrowserSessionLifecycleState,
    diagnostics?: StagehandDiagnosticCollector,
  ): void {
    const session = this.activeSessions.get(sessionId);
    if (session) {
      session.metadata.state = state;
      session.metadata.lastActiveAt = new Date().toISOString();
    }
    diagnostics?.setBrowserSessionStatus(state);
  }

  async closeSession(
    sessionId: string,
    failureReason?: string,
    diagnostics?: StagehandDiagnosticCollector,
  ): Promise<BrowserSessionMetadata | null> {
    const session = this.activeSessions.get(sessionId);
    if (!session) return null;

    const beforeCount = this.activeSessions.size;
    const cleanupStarted = new Date().toISOString();
    const cleanupStartMs = Date.now();
    session.metadata.state = 'CLOSING';
    diagnostics?.setBrowserSessionStatus('CLOSING');

    const cleanup = await BrowserCleanupManager.closeSessionResources({
      stagehand: session.stagehand,
      browser: session.browser,
      logger: this.logger,
      sessionId,
    });

    session.metadata.closedAt = new Date().toISOString();
    if (failureReason) {
      session.metadata.state = 'FAILED';
      session.metadata.failureReason = failureReason;
    } else if (cleanup.errors.length > 0) {
      session.metadata.state = 'FAILED';
      session.metadata.failureReason = cleanup.errors.join('; ');
    } else {
      session.metadata.state = 'CLOSED';
    }

    this.activeSessions.delete(sessionId);
    this.resourceManager.releaseSlot();
    const afterCount = this.activeSessions.size;

    diagnostics?.setBrowserSessionStatus(session.metadata.state);
    diagnostics?.setCleanupDiagnostics({
      stagehand_close_attempted: cleanup.stagehandCloseAttempted,
      stagehand_closed: cleanup.stagehandClosed,
      browser_close_attempted: cleanup.browserCloseAttempted,
      browser_closed: cleanup.browserClosed,
      active_sessions_before_cleanup: beforeCount,
      active_sessions_after_cleanup: afterCount,
      cleanup_errors: cleanup.errors,
      orphaned_process_count: null,
    });
    diagnostics?.markStage('browser_cleanup', cleanup.errors.length === 0 ? 'PASSED' : 'FAILED', {
      startedAt: cleanupStarted,
      durationMs: Date.now() - cleanupStartMs,
      errorCode: cleanup.errors.length > 0 ? 'CLEANUP_ERROR' : null,
      errorMessage: cleanup.errors.length > 0 ? cleanup.errors.join('; ') : null,
    });

    return { ...session.metadata };
  }

  async cleanupExpiredSessions(maxAgeMs: number): Promise<number> {
    const now = Date.now();
    let cleaned = 0;
    for (const [id, session] of this.activeSessions.entries()) {
      const age = now - Date.parse(session.metadata.lastActiveAt);
      if (age > maxAgeMs) {
        session.metadata.state = 'EXPIRED';
        await this.closeSession(id, `Session expired after ${age}ms inactivity`);
        cleaned += 1;
      }
    }
    return cleaned;
  }

  listActiveMetadata(): BrowserSessionMetadata[] {
    return Array.from(this.activeSessions.values()).map((s) => ({ ...s.metadata }));
  }

  async closeAllSessions(reason = 'Worker shutdown'): Promise<number> {
    const ids = Array.from(this.activeSessions.keys());
    for (const id of ids) {
      await this.closeSession(id, reason);
    }
    return ids.length;
  }
}
