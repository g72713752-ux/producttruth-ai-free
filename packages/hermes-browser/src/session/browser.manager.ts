import { randomUUID } from 'node:crypto';
import { mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright-core';
import {
  ChromiumLauncher,
  resolveChromiumExecutablePath,
  type ActiveLaunchedChromium,
} from '../launcher/chromium.launcher.js';
import {
  BrowserProviderConfigError,
  BrowserProviderRegistry,
} from '../providers/provider.registry.js';
import { BrowserRedactor } from '../security/redaction.js';
import { BrowserUrlPolicy, type UrlPolicyContext } from '../security/url-policy.js';
import { SupervisorRegistry, type CdpSupervisor } from '../supervisor/cdp.supervisor.js';
import type {
  BrowserProviderKind,
  BrowserProviderSessionMetadata,
  BrowserRuntimeSettings,
} from '../types.js';

export type BrowserSessionState =
  | 'CREATED'
  | 'STARTING'
  | 'READY'
  | 'NAVIGATING'
  | 'EXTRACTING'
  | 'CLOSING'
  | 'CLOSED'
  | 'FAILED'
  | 'EXPIRED';

export interface ManagedBrowserSessionInfo {
  sessionKey: string;
  sessionName: string;
  ownerId: string;
  provider: BrowserProviderKind;
  providerSessionId: string | null;
  cdpUrlRedacted: string;
  workspaceDir: string;
  state: BrowserSessionState;
  startedAt: string;
  lastActiveAt: string;
  closedAt?: string;
  failureReason?: string;
}

export interface ManagedBrowserSession {
  info: ManagedBrowserSessionInfo;
  cdpUrl: string;
  browser: Browser;
  context: BrowserContext;
  page: Page;
  supervisor: CdpSupervisor;
  urlPolicy: UrlPolicyContext;
  createdTargets: Set<string>;
  redactor: BrowserRedactor;
  close: () => Promise<void>;
}

export class BrowserManager {
  private readonly sessions = new Map<string, ManagedBrowserSession>();
  private readonly inflightLocks = new Map<string, Promise<unknown>>();
  private readonly supervisorRegistry = new SupervisorRegistry();
  private readonly providerRegistry: BrowserProviderRegistry;
  private readonly redactor = new BrowserRedactor();
  private reaperTimer: ReturnType<typeof setInterval> | null = null;
  private activeSlotCount = 0;

  constructor(
    private readonly settings: BrowserRuntimeSettings,
    customRegistry?: BrowserProviderRegistry,
  ) {
    this.providerRegistry = customRegistry ?? BrowserProviderRegistry.fromSettings(settings);
    void ChromiumLauncher.reapOrphans(settings.dataDir).catch(() => {});

    const intervalMs = Math.max(15_000, Math.min(60_000, settings.inactivityTimeoutS * 500));
    this.reaperTimer = setInterval(() => {
      void this.reapExpiredSessions().catch(() => {});
    }, intervalMs);
    this.reaperTimer.unref?.();
  }

  get activeCount(): number {
    return this.sessions.size;
  }

  get providerRegistryInstance(): BrowserProviderRegistry {
    return this.providerRegistry;
  }

  buildSessionKey(ownerId: string, sessionName = 'default'): string {
    const cleanOwner = ownerId.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 64) || 'anonymous';
    const cleanSession = sessionName.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 64) || 'default';
    return `${cleanOwner}::${cleanSession}`;
  }

  private getWorkspaceDir(sessionKey: string): string {
    const base = this.settings.dataDir
      ? resolve(this.settings.dataDir)
      : join(tmpdir(), 'producttruth-hermes-browser');
    const safeKey = sessionKey.replace(/[^A-Za-z0-9._-]/g, '_');
    const dir = join(base, 'workspaces', safeKey);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    return dir;
  }

  buildUrlPolicy(overrides?: Partial<UrlPolicyContext>): UrlPolicyContext {
    const isLocal = this.settings.provider === 'local';
    return {
      isLocalBackend: isLocal,
      allowPrivateUrls: Boolean(this.settings.allowPrivateUrls),
      websiteAllowlist: this.settings.websiteAllowlist,
      websiteDenylist: this.settings.websiteDenylist,
      ...overrides,
    };
  }

  async waitForCapacity(timeoutMs = this.settings.startTimeoutMs): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (this.activeSlotCount >= this.settings.maxConcurrency) {
      if (Date.now() > deadline) {
        throw new Error(
          `Browser concurrency limit (${this.settings.maxConcurrency}) reached; timed out waiting for slot.`,
        );
      }
      await new Promise((r) => setTimeout(r, 80));
    }
  }

  async getOrCreateSession(params: {
    ownerId: string;
    sessionName?: string;
    urlPolicyOverrides?: Partial<UrlPolicyContext>;
    usePersistentProfile?: boolean;
    headlessOverride?: boolean;
  }): Promise<ManagedBrowserSession> {
    if (!this.settings.enabled) {
      throw new Error('Browser automation is disabled (BROWSER_ENABLED=false).');
    }

    const sessionName = params.sessionName ?? 'default';
    const sessionKey = this.buildSessionKey(params.ownerId, sessionName);

    let existing = this.sessions.get(sessionKey);
    if (existing) {
      if (existing.info.ownerId !== params.ownerId) {
        throw new Error('Session ownership mismatch: cross-user browser access is forbidden.');
      }
      const requestedPolicy = this.buildUrlPolicy(params.urlPolicyOverrides);
      const policyChanged = JSON.stringify(requestedPolicy) !== JSON.stringify(existing.urlPolicy);
      if (policyChanged || existing.page.isClosed() || !existing.browser.isConnected()) {
        await this.closeSession(
          params.ownerId,
          sessionName,
          policyChanged
            ? 'Browser URL policy changed; session recreated'
            : 'Disconnected browser session replaced',
        );
        existing = undefined;
      } else {
        existing.info.lastActiveAt = new Date().toISOString();
        return existing;
      }
    }

    await this.waitForCapacity();
    this.activeSlotCount++;

    const workspaceDir = this.getWorkspaceDir(sessionKey);
    const urlPolicy = this.buildUrlPolicy(params.urlPolicyOverrides);
    const launchId = `${sessionKey}-${randomUUID().slice(0, 8)}`;

    let launchedChromium: ActiveLaunchedChromium | null = null;
    let cloudMeta: BrowserProviderSessionMetadata | null = null;
    let connectedBrowser: Browser | null = null;
    const providerAdapter =
      this.settings.provider !== 'local' && this.settings.provider !== 'cdp'
        ? this.providerRegistry.get(this.settings.provider)
        : undefined;

    try {
      let cdpUrl = '';
      let context: BrowserContext;

      if (this.settings.provider === 'local') {
        launchedChromium = await ChromiumLauncher.launch({
          launchId,
          ownerId: params.ownerId,
          settings:
            params.headlessOverride !== undefined
              ? { ...this.settings, headless: params.headlessOverride }
              : this.settings,
          usePersistentProfile: params.usePersistentProfile,
        });
        cdpUrl = launchedChromium.record.cdpWsUrl;
        connectedBrowser = launchedChromium.browser;
        context = launchedChromium.context;
      } else if (this.settings.provider === 'cdp') {
        if (!this.settings.cdpUrl?.trim()) {
          throw new BrowserProviderConfigError(
            'BROWSER_CDP_URL is required when BROWSER_PROVIDER=cdp.',
          );
        }
        cdpUrl = this.settings.cdpUrl.trim();
        connectedBrowser = await chromium.connectOverCDP(cdpUrl, {
          timeout: this.settings.startTimeoutMs,
        });
        context =
          connectedBrowser.contexts()[0] ??
          (await connectedBrowser.newContext({
            viewport: { width: 1366, height: 900 },
            locale: 'en-IN',
            ignoreHTTPSErrors: false,
          }));
      } else {
        if (!providerAdapter) {
          throw new BrowserProviderConfigError(
            `Unknown browser provider "${this.settings.provider}".`,
          );
        }
        if (!providerAdapter.isAvailable()) {
          throw new BrowserProviderConfigError(
            `Browser provider "${providerAdapter.displayName}" (${providerAdapter.name}) is not configured or missing credentials. Refusing silent local fallback.`,
          );
        }
        cloudMeta = await providerAdapter.createSession(launchId);
        cdpUrl = cloudMeta.cdpUrl;
        connectedBrowser = await chromium.connectOverCDP(cdpUrl, {
          timeout: this.settings.startTimeoutMs,
        });
        context =
          connectedBrowser.contexts()[0] ??
          (await connectedBrowser.newContext({
            viewport: { width: 1366, height: 900 },
            locale: 'en-IN',
            ignoreHTTPSErrors: false,
          }));
      }

      await this.attachNetworkRouteGuard(context, urlPolicy);

      // Isolate tab per named session (never reuse another session's existing tab on shared CDP)
      const existingPages = context.pages();
      const page =
        this.settings.provider === 'local' && existingPages[0]
          ? existingPages[0]
          : await context.newPage();

      const supervisor = await this.supervisorRegistry.getOrStart({
        taskId: sessionKey,
        cdpUrl,
        context,
        page,
        dialogPolicy: this.settings.dialogPolicy,
        dialogSafetyTimeoutS: this.settings.dialogSafetyTimeoutS,
        urlPolicy,
      });

      const info: ManagedBrowserSessionInfo = {
        sessionKey,
        sessionName,
        ownerId: params.ownerId,
        provider: this.settings.provider,
        providerSessionId:
          cloudMeta?.bbSessionId ?? (launchedChromium ? String(launchedChromium.record.pid) : null),
        cdpUrlRedacted: this.redactor.redactUrl(cdpUrl),
        workspaceDir,
        state: 'READY',
        startedAt: new Date().toISOString(),
        lastActiveAt: new Date().toISOString(),
      };

      const close = async () => {
        await this.supervisorRegistry.stop(sessionKey).catch(() => {});
        if (launchedChromium) {
          await launchedChromium.close();
        } else {
          if (connectedBrowser) {
            await connectedBrowser.close().catch(() => {});
          }
          if (cloudMeta && providerAdapter) {
            await providerAdapter.closeSession(cloudMeta.bbSessionId).catch(() => {});
          }
        }
      };

      const session: ManagedBrowserSession = {
        info,
        cdpUrl,
        browser: connectedBrowser,
        context,
        page,
        supervisor,
        urlPolicy,
        createdTargets: new Set<string>(),
        redactor: new BrowserRedactor(),
        close,
      };

      this.sessions.set(sessionKey, session);
      return session;
    } catch (error) {
      this.activeSlotCount = Math.max(0, this.activeSlotCount - 1);
      await this.supervisorRegistry.stop(sessionKey).catch(() => {});
      if (launchedChromium) {
        await launchedChromium.close().catch(() => {});
      } else {
        if (connectedBrowser) {
          await connectedBrowser.close().catch(() => {});
        }
        if (cloudMeta && providerAdapter) {
          await providerAdapter.emergencyCleanup(cloudMeta.bbSessionId).catch(() => {});
        }
      }
      throw error;
    }
  }

  private async attachNetworkRouteGuard(
    context: BrowserContext,
    urlPolicy: UrlPolicyContext,
  ): Promise<void> {
    await context.route('**/*', async (route) => {
      try {
        const request = route.request();
        const url = request.url();
        const resourceType = request.resourceType();

        // Subresource images/fonts from CDN domains may bypass the website allowlist, but
        // never the DNS/private-address/metadata checks.
        const effectivePolicy =
          resourceType === 'document' ||
          resourceType === 'xhr' ||
          resourceType === 'fetch' ||
          resourceType === 'websocket'
            ? urlPolicy
            : { ...urlPolicy, websiteAllowlist: undefined };
        // Fresh DNS resolution + address check at the actual request interception point.
        const verdict = await BrowserUrlPolicy.evaluateWithDns(url, effectivePolicy);

        if (!verdict.allowed) {
          await route.abort('blockedbyclient');
          return;
        }
        await route.continue();
      } catch {
        try {
          await route.abort('failed');
        } catch {
          // Page or request already closed
        }
      }
    });

    // Defense-in-depth against DNS rebinding: verify the IP Chromium actually connected to.
    context.on('response', (response) => {
      void (async () => {
        try {
          const url = response.url();
          if (!/^https?:\/\//i.test(url)) return;
          const addr = await response.serverAddr();
          if (!addr?.ipAddress) return;
          const resourceType = response.request().resourceType();
          const effectivePolicy =
            resourceType === 'document' ||
            resourceType === 'xhr' ||
            resourceType === 'fetch' ||
            resourceType === 'websocket'
              ? urlPolicy
              : { ...urlPolicy, websiteAllowlist: undefined };
          const verdict = BrowserUrlPolicy.evaluateResolvedAddress(
            addr.ipAddress,
            url,
            effectivePolicy,
          );
          if (!verdict.allowed) {
            await response
              .request()
              .frame()
              ?.page()
              ?.close()
              .catch(() => undefined);
          }
        } catch {
          // Response or page already closed
        }
      })();
    });

    // Playwright context.route does not intercept WebSocket handshakes.
    try {
      await context.routeWebSocket(/.*/, async (ws) => {
        try {
          const verdict = await BrowserUrlPolicy.evaluateWithDns(ws.url(), urlPolicy);
          if (!verdict.allowed) {
            await ws.close();
            return;
          }
          ws.connectToServer();
        } catch {
          try {
            await ws.close();
          } catch {
            // Socket already closed
          }
        }
      });
    } catch {
      // Older Playwright builds without WebSocket routing keep the HTTP route guard only.
    }
  }

  async withSessionLock<T>(sessionKey: string, fn: () => Promise<T>): Promise<T> {
    const previous = this.inflightLocks.get(sessionKey) ?? Promise.resolve();
    const run = previous.then(fn, fn);
    const tail = run.then(
      () => undefined,
      () => undefined,
    );
    this.inflightLocks.set(sessionKey, tail);
    try {
      return await run;
    } finally {
      if (this.inflightLocks.get(sessionKey) === tail) {
        this.inflightLocks.delete(sessionKey);
      }
    }
  }

  getSessionForOwner(ownerId: string, sessionName = 'default'): ManagedBrowserSession | null {
    const sessionKey = this.buildSessionKey(ownerId, sessionName);
    const session = this.sessions.get(sessionKey);
    if (!session) return null;
    if (session.info.ownerId !== ownerId) {
      return null;
    }
    return session;
  }

  listSessionsForOwner(ownerId: string): ManagedBrowserSessionInfo[] {
    return Array.from(this.sessions.values())
      .filter((s) => s.info.ownerId === ownerId)
      .map((s) => ({ ...s.info }));
  }

  listAllSessions(): ManagedBrowserSessionInfo[] {
    return Array.from(this.sessions.values()).map((s) => ({ ...s.info }));
  }

  async closeSession(ownerId: string, sessionName = 'default', reason?: string): Promise<boolean> {
    const sessionKey = this.buildSessionKey(ownerId, sessionName);
    const session = this.sessions.get(sessionKey);
    if (!session) return false;
    if (session.info.ownerId !== ownerId) {
      throw new Error('Forbidden: cannot close another user browser session.');
    }

    this.sessions.delete(sessionKey);
    this.activeSlotCount = Math.max(0, this.activeSlotCount - 1);
    session.info.state = 'CLOSING';
    try {
      await session.close();
      session.info.state = reason ? 'FAILED' : 'CLOSED';
      if (reason) session.info.failureReason = reason;
    } catch (error) {
      session.info.state = 'FAILED';
      session.info.failureReason = error instanceof Error ? error.message : String(error);
    } finally {
      session.info.closedAt = new Date().toISOString();
      try {
        rmSync(session.info.workspaceDir, { recursive: true, force: true });
      } catch {
        // ignore temp workspace cleanup issues
      }
    }
    return true;
  }

  async reapExpiredSessions(nowMs = Date.now()): Promise<number> {
    const maxIdleMs = Math.max(5_000, this.settings.inactivityTimeoutS * 1000);
    let cleaned = 0;
    for (const session of Array.from(this.sessions.values())) {
      const idleMs = nowMs - Date.parse(session.info.lastActiveAt);
      if (idleMs > maxIdleMs) {
        await this.closeSession(
          session.info.ownerId,
          session.info.sessionName,
          `Expired after ${idleMs}ms inactivity`,
        );
        cleaned++;
      }
    }
    return cleaned;
  }

  async shutdownAll(): Promise<void> {
    if (this.reaperTimer) {
      clearInterval(this.reaperTimer);
      this.reaperTimer = null;
    }
    for (const session of Array.from(this.sessions.values())) {
      await this.closeSession(session.info.ownerId, session.info.sessionName).catch(() => {});
    }
    await this.supervisorRegistry.stopAll().catch(() => {});
  }

  checkHealth(): {
    healthy: boolean;
    enabled: boolean;
    provider: BrowserProviderKind;
    executableFound: boolean;
    executablePath?: string;
    providerConfigured: boolean;
    activeSessions: number;
    maxConcurrency: number;
    message: string;
  } {
    let executablePath: string | undefined;
    let executableError: string | undefined;
    if (this.settings.provider === 'local') {
      try {
        executablePath = resolveChromiumExecutablePath(this.settings.executablePath);
      } catch (err) {
        executableError = err instanceof Error ? err.message : String(err);
      }
    }

    const executableFound = Boolean(executablePath);
    let providerConfigured = true;
    if (this.settings.provider === 'cdp') {
      providerConfigured = Boolean(this.settings.cdpUrl?.trim());
    } else if (this.settings.provider !== 'local') {
      providerConfigured = Boolean(
        this.providerRegistry.get(this.settings.provider)?.isAvailable(),
      );
    }

    const healthy =
      !this.settings.enabled ||
      (this.settings.provider === 'local' ? executableFound : providerConfigured);

    const message = !this.settings.enabled
      ? 'Hermes browser automation is disabled by configuration.'
      : this.settings.provider === 'local'
        ? executableFound
          ? 'Hermes local Chromium launcher ready'
          : (executableError ?? 'No local Chromium binary found')
        : providerConfigured
          ? `Hermes browser provider "${this.settings.provider}" ready`
          : `Hermes browser provider "${this.settings.provider}" missing credentials/configuration`;

    return {
      healthy,
      enabled: this.settings.enabled,
      provider: this.settings.provider,
      executableFound,
      ...(executablePath ? { executablePath } : {}),
      providerConfigured,
      activeSessions: this.sessions.size,
      maxConcurrency: this.settings.maxConcurrency,
      message,
    };
  }
}
