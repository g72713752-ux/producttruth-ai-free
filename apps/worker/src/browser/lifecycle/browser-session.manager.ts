import { randomUUID } from 'node:crypto';
import type { Page } from 'playwright-core';
import type { StructuredLogger } from '@producttruth/logger';
import {
  BrowserManager,
  HermesBrowserToolset,
  type BrowserProviderKind,
  type CdpSupervisor,
  type ManagedBrowserSession as HermesCoreSession,
} from '@producttruth/hermes-browser';
import { toHermesBrowserSettings, type WorkerBrowserConfig } from '../config/browser.config.js';
import type { BrowserDiagnosticCollector } from '../diagnostics/diagnostics.collector.js';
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
  browserProvider: BrowserProviderKind;
  headless: boolean;
  providerSessionId?: string;
  state: BrowserSessionLifecycleState;
  startedAt: string;
  lastActiveAt: string;
  closedAt?: string;
  failureReason?: string;
}

export interface ManagedBrowserSession {
  metadata: BrowserSessionMetadata;
  coreSession: HermesCoreSession;
  page: Page;
  supervisor: CdpSupervisor;
}

export class BrowserSessionManager {
  readonly browserManager: BrowserManager;
  readonly toolset: HermesBrowserToolset;
  private readonly activeSessions = new Map<string, ManagedBrowserSession>();

  constructor(
    private readonly config: WorkerBrowserConfig,
    private readonly resourceManager: BrowserResourceManager,
    private readonly logger?: StructuredLogger,
  ) {
    const hermesSettings = toHermesBrowserSettings(config);
    this.browserManager = new BrowserManager(hermesSettings);
    this.toolset = new HermesBrowserToolset(this.browserManager, {
      enabled: config.enabled,
      pageTimeoutMs: config.pageTimeoutMs,
      execTimeoutS: config.execTimeoutS,
    });
  }

  async startSession(params: {
    scrapingJobId: string;
    allowedFixtureHost?: string;
    headlessOverride?: boolean;
    diagnostics?: BrowserDiagnosticCollector;
  }): Promise<ManagedBrowserSession> {
    const sessionId = randomUUID();
    const now = new Date().toISOString();
    const effectiveHeadless = params.headlessOverride ?? this.config.headless;
    const metadata: BrowserSessionMetadata = {
      sessionId,
      scrapingJobId: params.scrapingJobId,
      browserProvider: this.config.browserProvider,
      headless: effectiveHeadless,
      state: 'CREATED',
      startedAt: now,
      lastActiveAt: now,
    };
    const diag = params.diagnostics;
    diag?.setBrowserSessionStatus('CREATED');

    if (diag) {
      await diag.runStage('browser_provider_initialization', async () => {
        if (!this.config.enabled) {
          throw new Error('Browser runtime is disabled (BROWSER_ENABLED=false).');
        }
        await this.resourceManager.waitForSlot(this.config.browserStartTimeoutMs);
        return { browserProvider: this.config.browserProvider };
      });
    } else {
      await this.resourceManager.waitForSlot(this.config.browserStartTimeoutMs);
    }

    const allowedOrigin = params.allowedFixtureHost
      ? `http://${params.allowedFixtureHost}`
      : undefined;
    const urlPolicy = OutboundRequestPolicy.buildUrlPolicy(allowedOrigin);

    try {
      metadata.state = 'STARTING';
      diag?.setBrowserSessionStatus('STARTING');

      const launchCore = async () =>
        this.browserManager.getOrCreateSession({
          ownerId: params.scrapingJobId,
          sessionName: sessionId,
          urlPolicyOverrides: urlPolicy,
          headlessOverride: params.headlessOverride,
        });

      const coreSession = diag
        ? await diag.runStage('chromium_launch', launchCore)
        : await launchCore();

      metadata.providerSessionId = coreSession.info.providerSessionId ?? undefined;

      const initFn = async () => {
        if (!coreSession.supervisor) {
          throw new Error('CDP supervisor failed to attach to browser session.');
        }
        return coreSession.page;
      };

      const page = diag
        ? await diag.runStage('hermes_browser_initialization', initFn)
        : await initFn();

      metadata.state = 'READY';
      metadata.lastActiveAt = new Date().toISOString();
      diag?.setBrowserSessionStatus('READY');

      const session: ManagedBrowserSession = {
        metadata,
        coreSession,
        page,
        supervisor: coreSession.supervisor,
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
        browserManager: this.browserManager,
        ownerId: params.scrapingJobId,
        sessionName: sessionId,
        reason: metadata.failureReason,
        logger: this.logger,
      });
      this.resourceManager.releaseSlot();
      const afterCount = this.activeSessions.size;

      diag?.setCleanupDiagnostics({
        supervisor_stop_attempted: cleanup.supervisorStopAttempted,
        supervisor_stopped: cleanup.supervisorStopped,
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
    diagnostics?: BrowserDiagnosticCollector,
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
    diagnostics?: BrowserDiagnosticCollector,
  ): Promise<BrowserSessionMetadata | null> {
    const session = this.activeSessions.get(sessionId);
    if (!session) return null;

    const beforeCount = this.activeSessions.size;
    const cleanupStarted = new Date().toISOString();
    const cleanupStartMs = Date.now();
    session.metadata.state = 'CLOSING';
    diagnostics?.setBrowserSessionStatus('CLOSING');

    const cleanup = await BrowserCleanupManager.closeSessionResources({
      browserManager: this.browserManager,
      ownerId: session.metadata.scrapingJobId,
      sessionName: sessionId,
      reason: failureReason,
      logger: this.logger,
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
      supervisor_stop_attempted: cleanup.supervisorStopAttempted,
      supervisor_stopped: cleanup.supervisorStopped,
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
    await this.browserManager.shutdownAll().catch(() => {});
    return ids.length;
  }
}
