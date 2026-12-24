import { randomUUID } from 'node:crypto';
import type {
  BrowserProviderAdapter,
  BrowserProviderSessionMetadata,
  BrowserRuntimeSettings,
} from '../types.js';
import { BrowserUrlPolicy } from '../security/url-policy.js';

export class BrowserProviderConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BrowserProviderConfigError';
  }
}

/**
 * Browserbase cloud provider over official REST + CDP websocket contract.
 * Never logs credentials and never silently falls back to local Chromium.
 */
export class BrowserbaseCloudProvider implements BrowserProviderAdapter {
  readonly name = 'browserbase';
  readonly displayName = 'Browserbase Cloud Browser';

  constructor(private readonly settings: BrowserRuntimeSettings) {}

  isAvailable(): boolean {
    return Boolean(this.settings.browserbaseApiKey?.trim());
  }

  async createSession(taskId: string): Promise<BrowserProviderSessionMetadata> {
    const apiKey = this.settings.browserbaseApiKey?.trim();
    if (!apiKey) {
      throw new BrowserProviderConfigError(
        'BROWSERBASE_API_KEY is required when BROWSER_PROVIDER=browserbase.',
      );
    }

    const res = await fetch('https://api.browserbase.com/v1/sessions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-BB-API-Key': apiKey,
      },
      body: JSON.stringify({
        ...(this.settings.browserbaseProjectId
          ? { projectId: this.settings.browserbaseProjectId }
          : {}),
        keepAlive: false,
      }),
      signal: AbortSignal.timeout(this.settings.startTimeoutMs),
    });

    if (!res.ok) {
      const body = await res.text().catch(() => '');
      throw new Error(
        `Browserbase session creation failed (HTTP ${res.status}): ${body.slice(0, 200)}`,
      );
    }

    const data = (await res.json()) as {
      id: string;
      connectUrl?: string;
      expiresAt?: string;
    };
    if (!data.id || !data.connectUrl) {
      throw new Error('Browserbase session response omitted session id or connectUrl.');
    }

    return {
      sessionName: `bb-${taskId}-${randomUUID().slice(0, 8)}`,
      bbSessionId: data.id,
      cdpUrl: data.connectUrl,
      expiresAt: data.expiresAt,
      features: { stealth: true, keepAlive: false },
    };
  }

  async closeSession(providerSessionId: string): Promise<boolean> {
    const apiKey = this.settings.browserbaseApiKey?.trim();
    if (!apiKey || !providerSessionId) return false;
    try {
      const res = await fetch(
        `https://api.browserbase.com/v1/sessions/${encodeURIComponent(providerSessionId)}`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-BB-API-Key': apiKey,
          },
          body: JSON.stringify({ status: 'REQUEST_RELEASE' }),
          signal: AbortSignal.timeout(10_000),
        },
      );
      return res.ok;
    } catch {
      return false;
    }
  }

  async emergencyCleanup(providerSessionId: string): Promise<void> {
    try {
      await this.closeSession(providerSessionId);
    } catch {
      // Never raise during emergency teardown
    }
  }
}

/**
 * Browser Use cloud provider adapter.
 */
export class BrowserUseCloudProvider implements BrowserProviderAdapter {
  readonly name = 'browser-use';
  readonly displayName = 'Browser Use Cloud';

  constructor(private readonly settings: BrowserRuntimeSettings) {}

  isAvailable(): boolean {
    return Boolean(this.settings.browserUseApiKey?.trim());
  }

  async createSession(taskId: string): Promise<BrowserProviderSessionMetadata> {
    const apiKey = this.settings.browserUseApiKey?.trim();
    if (!apiKey) {
      throw new BrowserProviderConfigError(
        'BROWSER_USE_API_KEY is required when BROWSER_PROVIDER=browser-use.',
      );
    }
    const res = await fetch('https://api.browser-use.com/api/v2/browsers', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Browser-Use-API-Key': apiKey,
      },
      body: JSON.stringify({
        timeout: Math.min(240, Math.ceil(this.settings.jobTimeoutMs / 60000)),
      }),
      signal: AbortSignal.timeout(this.settings.startTimeoutMs),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(
        `Browser Use session creation failed (HTTP ${res.status}): ${text.slice(0, 200)}`,
      );
    }
    const data = (await res.json()) as { id: string; cdpUrl?: string };
    if (!data.id || !data.cdpUrl) {
      throw new Error('Browser Use response missing id or cdpUrl.');
    }
    return {
      sessionName: `bu-${taskId}-${randomUUID().slice(0, 8)}`,
      bbSessionId: data.id,
      cdpUrl: data.cdpUrl,
      features: { stealth: true },
    };
  }

  async closeSession(providerSessionId: string): Promise<boolean> {
    const apiKey = this.settings.browserUseApiKey?.trim();
    if (!apiKey || !providerSessionId) return false;
    try {
      const res = await fetch(
        `https://api.browser-use.com/api/v2/browsers/${encodeURIComponent(providerSessionId)}`,
        {
          method: 'PATCH',
          headers: {
            'Content-Type': 'application/json',
            'X-Browser-Use-API-Key': apiKey,
          },
          body: JSON.stringify({ action: 'stop' }),
          signal: AbortSignal.timeout(10_000),
        },
      );
      return res.ok;
    } catch {
      return false;
    }
  }

  async emergencyCleanup(providerSessionId: string): Promise<void> {
    try {
      await this.closeSession(providerSessionId);
    } catch {
      // Best effort only
    }
  }
}

/**
 * Firecrawl browser provider adapter.
 */
export class FirecrawlCloudProvider implements BrowserProviderAdapter {
  readonly name = 'firecrawl';
  readonly displayName = 'Firecrawl Browser';

  constructor(private readonly settings: BrowserRuntimeSettings) {}

  isAvailable(): boolean {
    return Boolean(this.settings.firecrawlApiKey?.trim());
  }

  private resolveFirecrawlBaseUrl(): string {
    const raw = (this.settings.firecrawlApiUrl || 'https://api.firecrawl.dev').replace(/\/+$/, '');
    let parsed: URL;
    try {
      parsed = new URL(raw);
    } catch {
      throw new BrowserProviderConfigError('FIRECRAWL_API_URL must be a valid HTTPS URL.');
    }
    if (parsed.protocol !== 'https:') {
      throw new BrowserProviderConfigError('FIRECRAWL_API_URL must use HTTPS.');
    }
    const verdict = BrowserUrlPolicy.evaluateSync(parsed.toString(), {
      isLocalBackend: false,
      allowPrivateUrls: false,
    });
    if (!verdict.allowed) {
      throw new BrowserProviderConfigError(
        `FIRECRAWL_API_URL is not permitted: ${verdict.reason ?? 'blocked URL'}`,
      );
    }
    return raw;
  }

  async createSession(taskId: string): Promise<BrowserProviderSessionMetadata> {
    const apiKey = this.settings.firecrawlApiKey?.trim();
    if (!apiKey) {
      throw new BrowserProviderConfigError(
        'FIRECRAWL_API_KEY is required when BROWSER_PROVIDER=firecrawl.',
      );
    }
    const baseUrl = this.resolveFirecrawlBaseUrl();
    const res = await fetch(`${baseUrl}/v2/browser`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({ ttl: this.settings.inactivityTimeoutS }),
      signal: AbortSignal.timeout(this.settings.startTimeoutMs),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(
        `Firecrawl browser creation failed (HTTP ${res.status}): ${text.slice(0, 200)}`,
      );
    }
    const data = (await res.json()) as { id: string; cdpUrl?: string; expiresAt?: string };
    if (!data.id || !data.cdpUrl) {
      throw new Error('Firecrawl browser response missing id or cdpUrl.');
    }
    return {
      sessionName: `fc-${taskId}-${randomUUID().slice(0, 8)}`,
      bbSessionId: data.id,
      cdpUrl: data.cdpUrl,
      expiresAt: data.expiresAt,
      features: { stealth: true },
    };
  }

  async closeSession(providerSessionId: string): Promise<boolean> {
    const apiKey = this.settings.firecrawlApiKey?.trim();
    if (!apiKey || !providerSessionId) return false;
    let baseUrl: string;
    try {
      baseUrl = this.resolveFirecrawlBaseUrl();
    } catch {
      return false;
    }
    try {
      const res = await fetch(`${baseUrl}/v2/browser/${encodeURIComponent(providerSessionId)}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${apiKey}` },
        signal: AbortSignal.timeout(10_000),
      });
      return res.ok;
    } catch {
      return false;
    }
  }

  async emergencyCleanup(providerSessionId: string): Promise<void> {
    try {
      await this.closeSession(providerSessionId);
    } catch {
      // Best effort
    }
  }
}

export class BrowserProviderRegistry {
  private readonly providers = new Map<string, BrowserProviderAdapter>();

  register(provider: BrowserProviderAdapter): void {
    this.providers.set(provider.name, provider);
  }

  get(name: string): BrowserProviderAdapter | undefined {
    return this.providers.get(name);
  }

  list(): BrowserProviderAdapter[] {
    return Array.from(this.providers.values());
  }

  static fromSettings(settings: BrowserRuntimeSettings): BrowserProviderRegistry {
    const registry = new BrowserProviderRegistry();
    registry.register(new BrowserbaseCloudProvider(settings));
    registry.register(new BrowserUseCloudProvider(settings));
    registry.register(new FirecrawlCloudProvider(settings));
    return registry;
  }
}
