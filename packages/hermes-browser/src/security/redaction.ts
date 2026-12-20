import { createCipheriv, randomBytes } from 'node:crypto';
import type { BrowserVaultAdapter } from '../types.js';

const SECRET_PREFIX_PATTERNS: RegExp[] = [
  /\bsk-[A-Za-z0-9_-](?:\.?[A-Za-z0-9_-]){9,}/g,
  /\bsk_live_[A-Za-z0-9]{10,}/g,
  /\bsk_test_[A-Za-z0-9]{10,}/g,
  /\brk_live_[A-Za-z0-9]{10,}/g,
  /\bghp_[A-Za-z0-9]{10,}/g,
  /\bgithub_pat_[A-Za-z0-9_]{10,}/g,
  /\bgho_[A-Za-z0-9]{10,}/g,
  /\bghs_[A-Za-z0-9]{10,}/g,
  /\bAIza[A-Za-z0-9_-]{30,}/g,
  /\bGOCSPX-[A-Za-z0-9_-]{8,}/g,
  /\bya29\.[A-Za-z0-9._-]{20,}/g,
  /\bfc-[A-Za-z0-9]{10,}/g,
  /\bbb_live_[A-Za-z0-9_-]{10,}/g,
  /\bAKIA[A-Z0-9]{16}/g,
  /\bxox[baprs]-[A-Za-z0-9-]{10,}/g,
  /\bBearer\s+[A-Za-z0-9._-]{12,}/gi,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g,
  /\bsb_(?:secret|publishable)_[A-Za-z0-9_-]{10,}/g,
];

const SENSITIVE_QUERY_KEYS = new Set([
  'access_token',
  'refresh_token',
  'id_token',
  'token',
  'api_key',
  'apikey',
  'client_secret',
  'password',
  'auth',
  'jwt',
  'session',
  'secret',
  'key',
  'code',
  'signature',
  'x-amz-signature',
  'x-goog-signature',
  'sig',
  'usertoken',
]);

export const REDACT_WALK_MAX_DEPTH = 320;
export const REDACT_WALK_DEPTH_MARKER = '[redacted: nesting limit]';

function maskSecretValue(token: string): string {
  if (token.length < 18) return '***';
  return `${token.slice(0, 6)}...${token.slice(-4)}`;
}

export class BrowserRedactor {
  private readonly registeredSecrets = new Set<string>();

  registerSecret(secret: string): void {
    if (secret && secret.length >= 4) {
      this.registeredSecrets.add(secret);
    }
  }

  clearRegisteredSecrets(): void {
    this.registeredSecrets.clear();
  }

  redactText(input: string): string {
    if (!input) return input;
    let output = input;

    for (const secret of this.registeredSecrets) {
      if (output.includes(secret)) {
        output = output.split(secret).join('***');
      }
    }

    for (const pattern of SECRET_PREFIX_PATTERNS) {
      output = output.replace(pattern, (match) => {
        if (/^Bearer\s+/i.test(match)) {
          return 'Bearer ***';
        }
        return maskSecretValue(match);
      });
    }

    output = output.replace(
      /(["']?(?:api[_-]?key|token|secret|password|authorization|cookie|set-cookie)["']?\s*[:=]\s*["']?)([^"'\s,;}{]{6,})(["']?)/gi,
      (_m, prefix: string, value: string, suffix: string) =>
        `${prefix}${maskSecretValue(value)}${suffix}`,
    );

    // Redact CDP URLs with query tokens or userinfo
    output = output.replace(
      /(wss?:\/\/)([^/\s:@]+:[^/\s@]+@)?([^\s"']+)/gi,
      (_m, proto: string, _auth: string | undefined, rest: string) => {
        const cleaned = this.redactUrl(`${proto}${rest}`);
        return cleaned;
      },
    );

    return output;
  }

  redactUrl(rawUrl: string): string {
    if (!rawUrl) return rawUrl;
    try {
      const parsed = new URL(rawUrl);
      if (parsed.username || parsed.password) {
        parsed.username = '***';
        parsed.password = '***';
      }
      for (const [k, v] of parsed.searchParams.entries()) {
        if (SENSITIVE_QUERY_KEYS.has(k.toLowerCase()) || this.hasSecretShape(v)) {
          parsed.searchParams.set(k, '***');
        }
      }
      return parsed.toString();
    } catch {
      return this.redactText(rawUrl);
    }
  }

  redactCdpValue<T>(value: T, options?: { opaqueBinaryKeys?: Set<string>; depth?: number }): T {
    const depth = options?.depth ?? 0;
    if (depth >= REDACT_WALK_MAX_DEPTH) {
      return REDACT_WALK_DEPTH_MARKER as unknown as T;
    }
    if (typeof value === 'string') {
      return this.redactText(value) as unknown as T;
    }
    if (Array.isArray(value)) {
      return value.map((item) =>
        this.redactCdpValue(item, {
          opaqueBinaryKeys: options?.opaqueBinaryKeys,
          depth: depth + 1,
        }),
      ) as unknown as T;
    }
    if (value && typeof value === 'object') {
      const record = value as Record<string, unknown>;
      const base64Flagged = record.base64Encoded === true;
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(record)) {
        const safeKey = this.redactText(k);
        const isOpaque =
          typeof v === 'string' &&
          ((options?.opaqueBinaryKeys?.has(k) ?? false) ||
            (base64Flagged && (k === 'body' || k === 'data' || k === 'postData')));
        out[safeKey] = isOpaque
          ? v
          : this.redactCdpValue(v, {
              opaqueBinaryKeys: options?.opaqueBinaryKeys,
              depth: depth + 1,
            });
      }
      return out as T;
    }
    return value;
  }

  hasSecretShape(candidate: string): boolean {
    if (!candidate) return false;
    for (const secret of this.registeredSecrets) {
      if (candidate.includes(secret)) return true;
    }
    return SECRET_PREFIX_PATTERNS.some((p) => {
      p.lastIndex = 0;
      return p.test(candidate);
    });
  }
}

export function sanitizeChildProcessEnv(
  baseEnv: NodeJS.ProcessEnv = process.env,
): Record<string, string> {
  const safe: Record<string, string> = {};
  const secretKeyPattern =
    /(?:KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL|COOKIE|DATABASE_URL|REDIS_URL|AUTH)/i;
  for (const [k, v] of Object.entries(baseEnv)) {
    if (v === undefined) continue;
    if (secretKeyPattern.test(k)) continue;
    safe[k] = v;
  }
  const existingNoProxy = safe.NO_PROXY ?? safe.no_proxy ?? '';
  const loopbackHosts = ['127.0.0.1', 'localhost', '::1'];
  const merged = Array.from(
    new Set([
      ...existingNoProxy
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
      ...loopbackHosts,
    ]),
  ).join(',');
  safe.NO_PROXY = merged;
  safe.no_proxy = merged;
  return safe;
}

export function maskTypedInputDisplay(code: string): string {
  if (!code) return code;
  let masked = code.replace(
    /\bfill_input\s*\(\s*([^,]+?)\s*,\s*(['"`])(?:\\.|(?!\2).)*\2\s*\)/g,
    'fill_input($1, "***")',
  );
  masked = masked.replace(/\.value\s*=(?!=)\s*(['"`])(?:\\.|(?!\1).)*\1/g, '.value = "***"');
  return masked;
}

/**
 * Default model-blind vault adapter: disabled until an explicit encrypted credential
 * store is configured. Never exposes plaintext secrets.
 */
export class DisabledBrowserVault implements BrowserVaultAdapter {
  readonly enabled = false;

  async listItems(): Promise<[]> {
    return [];
  }

  async resolveForFill(params: { ownerId: string; handle: string; currentOrigin: string }) {
    // Keep randomBytes import clean if needed later; explicitly refuse autofill when disabled.
    void createCipheriv;
    void randomBytes;
    return {
      allowed: false,
      origin: params.currentOrigin,
      kind: 'login' as const,
      reason: 'Browser credential vault autofill is disabled in this environment.',
    };
  }
}
