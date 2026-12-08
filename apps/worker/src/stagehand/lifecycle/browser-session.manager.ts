import { randomUUID } from 'node:crypto';
import type { Page, Stagehand, StagehandBrowser } from '@browserbasehq/stagehand';
import type { StructuredLogger } from '@producttruth/logger';
import type { StagehandRuntimeConfig } from '../config/stagehand.config.js';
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

    await this.resourceManager.waitForSlot(this.config.browserStartTimeoutMs);
    let browser: StagehandBrowser | null = null;
    let stagehand: Stagehand | null = null;

    try {
      metadata.state = 'STARTING';
      browser = await BrowserFactory.createBrowser(this.config);
      metadata.providerSessionId = browser.sessionId;

      stagehand = await StagehandFactory.createStagehand(browser, this.config);
      const browserContext = stagehand.browser.context;
      await OutboundRequestPolicy.applyToContext(browserContext, params.allowedFixtureHost);

      const page = (await browserContext.activePage()) ?? (await browserContext.newPage());

      metadata.state = 'READY';
      metadata.lastActiveAt = new Date().toISOString();

      const session: ManagedBrowserSession = { metadata, browser, stagehand, page };
      this.activeSessions.set(sessionId, session);
      return session;
    } catch (error) {
      metadata.state = 'FAILED';
      metadata.failureReason = error instanceof Error ? error.message : String(error);
      await BrowserCleanupManager.closeSessionResources({
        stagehand,
        browser,
        logger: this.logger,
        sessionId,
      });
      this.resourceManager.releaseSlot();
      throw error;
    }
  }

  updateState(sessionId: string, state: BrowserSessionLifecycleState): void {
    const session = this.activeSessions.get(sessionId);
    if (session) {
      session.metadata.state = state;
      session.metadata.lastActiveAt = new Date().toISOString();
    }
  }

  async closeSession(
    sessionId: string,
    failureReason?: string,
  ): Promise<BrowserSessionMetadata | null> {
    const session = this.activeSessions.get(sessionId);
    if (!session) return null;

    session.metadata.state = 'CLOSING';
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
}
