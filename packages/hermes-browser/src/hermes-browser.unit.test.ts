import { describe, expect, it, vi } from 'vitest';
import {
  BrowserbaseCloudProvider,
  BrowserManager,
  BrowserProviderConfigError,
  BrowserProviderRegistry,
  BrowserRedactor,
  BrowserUrlPolicy,
  BrowserUseCloudProvider,
  DisabledBrowserVault,
  FirecrawlCloudProvider,
  HermesBrowserToolset,
  maskTypedInputDisplay,
  parseConstrainedBrowserCode,
  sanitizeChildProcessEnv,
  type BrowserProviderAdapter,
  type BrowserRuntimeSettings,
} from './index.js';

function makeSettings(overrides: Partial<BrowserRuntimeSettings> = {}): BrowserRuntimeSettings {
  return {
    enabled: true,
    provider: 'local',
    headless: true,
    maxConcurrency: 2,
    startTimeoutMs: 30_000,
    pageTimeoutMs: 15_000,
    jobTimeoutMs: 60_000,
    inactivityTimeoutS: 120,
    execTimeoutS: 60,
    allowPrivateUrls: false,
    dialogPolicy: 'must_respond',
    dialogSafetyTimeoutS: 30,
    ...overrides,
  };
}

describe('Hermes Browser URL Policy, Redaction, Providers, and DSL Security', () => {
  it('blocks cloud metadata, private IPs, DNS rebinding, schemes, and secret-carrying URLs', async () => {
    const policy = {
      isLocalBackend: false,
      allowPrivateUrls: false,
      websiteDenylist: ['evil.example.com'],
    };

    expect(
      BrowserUrlPolicy.evaluateSync('http://169.254.169.254/latest/meta-data/', policy).allowed,
    ).toBe(false);
    expect(BrowserUrlPolicy.evaluateSync('http://0xa9fea9fe/', policy).code).toBe(
      'METADATA_BLOCKED',
    );
    expect(
      BrowserUrlPolicy.evaluateSync('http://metadata.google.internal/computeMetadata/v1/', policy)
        .code,
    ).toBe('METADATA_BLOCKED');
    expect(BrowserUrlPolicy.evaluateSync('http://127.0.0.1:4000/api/v1/health', policy).code).toBe(
      'PRIVATE_ADDRESS_BLOCKED',
    );
    expect(BrowserUrlPolicy.evaluateSync('http://100.64.0.5/', policy).code).toBe(
      'PRIVATE_ADDRESS_BLOCKED',
    );
    // IPv4-mapped/compatible IPv6 forms must not bypass metadata or private-address checks
    expect(BrowserUrlPolicy.evaluateSync('http://[::ffff:169.254.169.254]/', policy).code).toBe(
      'METADATA_BLOCKED',
    );
    expect(BrowserUrlPolicy.evaluateSync('http://[::ffff:127.0.0.1]/', policy).code).toBe(
      'PRIVATE_ADDRESS_BLOCKED',
    );
    expect(
      BrowserUrlPolicy.evaluateSync('http://[0:0:0:0:0:ffff:a9fe:a9fe]/', policy).allowed,
    ).toBe(false);
    expect(BrowserUrlPolicy.evaluateSync('file:///etc/passwd', policy).code).toBe('UNSAFE_SCHEME');
    expect(BrowserUrlPolicy.evaluateSync('https://user:pass@amazon.in/', policy).code).toBe(
      'URL_EMBEDDED_CREDENTIALS',
    );
    expect(
      BrowserUrlPolicy.evaluateSync('https://amazon.in/?q=sk%2D1234567890abcdefghijklmnop', policy)
        .code,
    ).toBe('SECRET_IN_URL');
    expect(
      BrowserUrlPolicy.evaluateSync('https://sub.evil.example.com/test', {
        ...policy,
        websiteDenylist: ['*.evil.example.com'],
      }).code,
    ).toBe('WEBSITE_POLICY_DENIED');

    // Cloud metadata stays blocked even when local backend allows private URLs
    expect(
      BrowserUrlPolicy.evaluateSync('http://169.254.169.254/', {
        isLocalBackend: true,
        allowPrivateUrls: true,
      }).code,
    ).toBe('METADATA_BLOCKED');

    // DNS rebinding guard: hostname resolving to loopback/private IP is rejected
    const dnsVerdict = await BrowserUrlPolicy.evaluateWithDns(
      'https://rebind.attacker.test/',
      policy,
      async () => [{ address: '127.0.0.1', family: 4 }] as never,
    );
    expect(dnsVerdict.allowed).toBe(false);
    expect(dnsVerdict.code).toBe('DNS_RESOLUTION_BLOCKED');

    // DNS lookup failure must fail CLOSED (block the request)
    const dnsFailureVerdict = await BrowserUrlPolicy.evaluateWithDns(
      'https://unresolvable.example/',
      policy,
      async () => {
        throw new Error('ENOTFOUND');
      },
    );
    expect(dnsFailureVerdict.allowed).toBe(false);
    expect(dnsFailureVerdict.code).toBe('DNS_RESOLUTION_BLOCKED');
    expect(dnsFailureVerdict.reason).toContain('DNS resolution failed');

    // Empty DNS answer set must also fail CLOSED
    const emptyDnsVerdict = await BrowserUrlPolicy.evaluateWithDns(
      'https://empty.example/',
      policy,
      async () => [] as never,
    );
    expect(emptyDnsVerdict.allowed).toBe(false);
    expect(emptyDnsVerdict.code).toBe('DNS_RESOLUTION_BLOCKED');

    // Resolved-address revalidation blocks private/metadata answers even for allowlisted hosts
    const rebindingPolicy = {
      ...policy,
      websiteAllowlist: ['rebind.example'],
      allowedOrigins: ['https://rebind.example'],
    };
    expect(
      BrowserUrlPolicy.evaluateResolvedAddress(
        '169.254.169.254',
        'https://rebind.example/',
        rebindingPolicy,
      ).allowed,
    ).toBe(false);
    expect(
      BrowserUrlPolicy.evaluateResolvedAddress('127.0.0.1', 'https://public.example/', policy)
        .allowed,
    ).toBe(false);
    expect(
      BrowserUrlPolicy.evaluateResolvedAddress('93.184.216.34', 'https://public.example/', policy)
        .allowed,
    ).toBe(true);
    expect(
      BrowserUrlPolicy.evaluateResolvedAddress('127.0.0.1', 'http://127.0.0.1:8080/', policy).code,
    ).toBe('DNS_RESOLUTION_BLOCKED');
    expect(
      BrowserUrlPolicy.evaluateResolvedAddress('127.0.0.1', 'http://127.0.0.1:8080/', {
        ...policy,
        allowedOrigins: ['http://127.0.0.1:8080'],
      }).allowed,
    ).toBe(true);
  });

  it('redacts typed passwords, API keys, CDP tokens, and child environment secrets cleanly', () => {
    const redactor = new BrowserRedactor();
    redactor.registerSecret('SuperSecretPassword99!');
    expect(
      redactor.redactText('auth=Bearer sk-abcdefghijklmnopqrstuvwxyz123456 SuperSecretPassword99!'),
    ).not.toContain('SuperSecretPassword99!');
    expect(
      redactor.redactText('ws://user:pw@127.0.0.1:9222/devtools/browser/1?token=secret123'),
    ).not.toContain('secret123');

    const maskedCode = maskTypedInputDisplay(`fill_input("#password", "hunter2")`);
    expect(maskedCode).toContain('"***"');
    expect(maskedCode).not.toContain('hunter2');

    // Binary screenshot payload preserves base64 bytes while nested text fields are redacted
    const cdpOut = redactor.redactCdpValue(
      { data: 'gAAAABase64ImagePayloadHere', meta: 'token=sk-1234567890abcdef123456' },
      { opaqueBinaryKeys: new Set(['data']) },
    );
    expect(cdpOut.data).toBe('gAAAABase64ImagePayloadHere');
    expect(cdpOut.meta).not.toContain('sk-1234567890abcdef123456');

    const cleanEnv = sanitizeChildProcessEnv({
      PATH: '/usr/bin',
      OPENAI_API_KEY: 'sk-123',
      SUPABASE_SECRET_KEY: 'sb_secret_123',
      DATABASE_URL: 'postgres://secret',
    });
    expect(cleanEnv.OPENAI_API_KEY).toBeUndefined();
    expect(cleanEnv.SUPABASE_SECRET_KEY).toBeUndefined();
    expect(cleanEnv.DATABASE_URL).toBeUndefined();
    expect(cleanEnv.NO_PROXY).toContain('127.0.0.1');
  });

  it('rejects unsafe arbitrary code statements in constrained helper DSL parser', () => {
    expect(() =>
      parseConstrainedBrowserCode(`require('child_process').execSync('whoami')`),
    ).toThrow(/Unsupported statement/);
    expect(() => parseConstrainedBrowserCode(`process.exit(1)`)).toThrow(/Unsupported statement/);

    const parsed = parseConstrainedBrowserCode(`
      # Inspect example product
      new_tab("https://www.amazon.in/dp/B09XS7JWHH")
      wait_for_load()
      page_info()
      capture_screenshot("amz")
    `);
    expect(parsed.stepLabel).toBe('Inspect example product');
    expect(parsed.steps).toHaveLength(4);
    expect(parsed.steps[0]?.type).toBe('new_tab');
  });

  it('honors explicit cloud provider selection without silent local fallback and tests mock lifecycle', async () => {
    const bb = new BrowserbaseCloudProvider(
      makeSettings({ provider: 'browserbase', browserbaseApiKey: '' }),
    );
    const bu = new BrowserUseCloudProvider(
      makeSettings({ provider: 'browser-use', browserUseApiKey: '' }),
    );
    const fc = new FirecrawlCloudProvider(
      makeSettings({ provider: 'firecrawl', firecrawlApiKey: '' }),
    );

    expect(bb.isAvailable()).toBe(false);
    expect(bu.isAvailable()).toBe(false);
    expect(fc.isAvailable()).toBe(false);
    await expect(bb.createSession('t1')).rejects.toThrow(BrowserProviderConfigError);
    await expect(bu.createSession('t2')).rejects.toThrow(BrowserProviderConfigError);
    await expect(fc.createSession('t3')).rejects.toThrow(BrowserProviderConfigError);

    const mockAdapter: BrowserProviderAdapter = {
      name: 'mock',
      displayName: 'Mock Cloud Provider',
      isAvailable: () => true,
      createSession: vi.fn(async () => ({
        sessionName: 'mock-1',
        bbSessionId: 'mock-sess-1',
        cdpUrl: 'ws://127.0.0.1:59998/devtools/browser/fake',
        features: { stealth: true },
      })),
      closeSession: vi.fn(async () => true),
      emergencyCleanup: vi.fn(async () => undefined),
    };

    const registry = new BrowserProviderRegistry();
    registry.register(mockAdapter);
    const manager = new BrowserManager(makeSettings({ provider: 'mock' }), registry);
    // Attempting CDP connect against non-listening fake ws triggers emergencyCleanup without silent local Chromium launch
    await expect(
      manager.getOrCreateSession({ ownerId: 'user-1', sessionName: 's1' }),
    ).rejects.toThrow();
    expect(mockAdapter.createSession).toHaveBeenCalledTimes(1);
    expect(mockAdapter.emergencyCleanup).toHaveBeenCalledWith('mock-sess-1');
    await manager.shutdownAll();
  });

  it('hides browser tools when disabled and keeps disabled vault safe', async () => {
    const manager = new BrowserManager(makeSettings({ enabled: false }));
    const toolset = new HermesBrowserToolset(
      manager,
      { enabled: false, pageTimeoutMs: 5000, execTimeoutS: 30 },
      new DisabledBrowserVault(),
    );
    expect(toolset.getToolSchemas({ ownerId: 'user-1' })).toEqual([]);
    const vaultRes = await toolset.executeBrowserVault({ ownerId: 'user-1', action: 'list' });
    expect(vaultRes.success).toBe(false);
    await manager.shutdownAll();
  });
});
