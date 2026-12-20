import dns from 'node:dns/promises';
import { isIP } from 'node:net';
import { BrowserRedactor } from './redaction.js';

const ALWAYS_BLOCKED_HOSTNAMES = new Set([
  'metadata.google.internal',
  'metadata',
  '169.254.169.254',
  '100.100.100.200',
  'fd00:ec2::254',
]);

const PRIVATE_SUFFIXES = ['.localhost', '.local', '.lan', '.internal'];

export interface UrlPolicyContext {
  isLocalBackend: boolean;
  allowPrivateUrls: boolean;
  allowLocalhostInLocalMode?: boolean;
  allowedOrigins?: string[];
  websiteAllowlist?: string[];
  websiteDenylist?: string[];
}

export interface UrlSafetyVerdict {
  allowed: boolean;
  normalizedUrl?: string;
  reason?: string;
  code?:
    | 'MALFORMED_URL'
    | 'UNSAFE_SCHEME'
    | 'URL_EMBEDDED_CREDENTIALS'
    | 'SECRET_IN_URL'
    | 'METADATA_BLOCKED'
    | 'PRIVATE_ADDRESS_BLOCKED'
    | 'DNS_RESOLUTION_BLOCKED'
    | 'WEBSITE_POLICY_DENIED';
}

function parseNumericIpv4(host: string): string | null {
  // Handle decimal, hex (0x7f000001), or dotted octal/hex encodings that Chromium parses as IPv4
  if (/^0x[0-9a-f]+$/i.test(host)) {
    const val = Number.parseInt(host, 16);
    if (Number.isFinite(val) && val >= 0 && val <= 0xffffffff) {
      return [(val >>> 24) & 0xff, (val >>> 16) & 0xff, (val >>> 8) & 0xff, val & 0xff].join('.');
    }
  }
  if (/^\d+$/.test(host)) {
    const val = Number.parseInt(host, 10);
    if (Number.isFinite(val) && val >= 0 && val <= 0xffffffff) {
      return [(val >>> 24) & 0xff, (val >>> 16) & 0xff, (val >>> 8) & 0xff, val & 0xff].join('.');
    }
  }
  return null;
}

export function isMetadataIpOrHost(rawHost: string): boolean {
  const clean = rawHost
    .replace(/^\[|\]$/g, '')
    .trim()
    .toLowerCase()
    .replace(/\.$/, '');
  if (ALWAYS_BLOCKED_HOSTNAMES.has(clean)) {
    return true;
  }
  const numeric = parseNumericIpv4(clean);
  const ipCandidate = numeric ?? clean;
  if (isIP(ipCandidate) === 4) {
    const [a = 0, b = 0] = ipCandidate.split('.').map((n) => Number.parseInt(n, 10));
    // 169.254.0.0/16 link-local / cloud IMDS
    if (a === 169 && b === 254) return true;
  }
  if (isIP(ipCandidate) === 6) {
    if (ipCandidate.startsWith('fe80:') || ipCandidate.startsWith('fd00:ec2::')) {
      return true;
    }
    if (ipCandidate.startsWith('::ffff:')) {
      return isMetadataIpOrHost(ipCandidate.slice('::ffff:'.length));
    }
  }
  return false;
}

export function isPrivateOrReservedAddress(rawHost: string): boolean {
  const clean = rawHost
    .replace(/^\[|\]$/g, '')
    .trim()
    .toLowerCase()
    .replace(/\.$/, '');
  if (!clean) return true;
  if (clean === 'localhost' || PRIVATE_SUFFIXES.some((s) => clean.endsWith(s))) {
    return true;
  }
  const numeric = parseNumericIpv4(clean);
  const ipCandidate = numeric ?? clean;
  const version = isIP(ipCandidate);
  if (version === 0) return false;

  if (version === 4) {
    const [a = 0, b = 0] = ipCandidate.split('.').map((n) => Number.parseInt(n, 10));
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64.0.0/10
    if (a >= 224) return true;
    return false;
  }

  if (ipCandidate.startsWith('::ffff:')) {
    return isPrivateOrReservedAddress(ipCandidate.slice('::ffff:'.length));
  }
  return (
    ipCandidate === '::1' ||
    ipCandidate === '::' ||
    ipCandidate.startsWith('fc') ||
    ipCandidate.startsWith('fd') ||
    ipCandidate.startsWith('fe80:')
  );
}

function matchesHostRule(hostname: string, rule: string): boolean {
  const cleanRule = rule.trim().toLowerCase().replace(/:\d+$/, '');
  if (!cleanRule) return false;
  if (cleanRule.startsWith('*.')) {
    const suffix = cleanRule.slice(1); // .domain.com
    return hostname === cleanRule.slice(2) || hostname.endsWith(suffix);
  }
  return hostname === cleanRule;
}

export class BrowserUrlPolicy {
  private static readonly redactor = new BrowserRedactor();

  static containsSecretLiteral(rawUrl: string): boolean {
    let decoded: string;
    try {
      decoded = decodeURIComponent(rawUrl);
    } catch {
      decoded = rawUrl;
    }
    return this.redactor.hasSecretShape(rawUrl) || this.redactor.hasSecretShape(decoded);
  }

  static extractHttpUrlLiterals(text: string): string[] {
    if (!text) return [];
    const matches = text.match(/https?:\/\/[^\s'"`)\]<>]+/gi) ?? [];
    return matches.map((m) => m.replace(/[.,;]+$/, ''));
  }

  static evaluateSync(rawUrl: string, policy: UrlPolicyContext): UrlSafetyVerdict {
    const trimmed = (rawUrl ?? '').trim();
    if (!trimmed) {
      return { allowed: false, code: 'MALFORMED_URL', reason: 'URL must not be empty.' };
    }

    if (trimmed.toLowerCase() === 'about:blank') {
      return { allowed: true, normalizedUrl: 'about:blank' };
    }

    if (
      Array.from(trimmed).some((ch) => {
        const code = ch.charCodeAt(0);
        return code <= 0x1f || code === 0x7f;
      })
    ) {
      return {
        allowed: false,
        code: 'MALFORMED_URL',
        reason: 'Blocked: URL contains control characters or ambiguous authority.',
      };
    }

    let parsed: URL;
    try {
      parsed = new URL(trimmed);
    } catch {
      return { allowed: false, code: 'MALFORMED_URL', reason: `Malformed URL: ${trimmed}` };
    }

    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return {
        allowed: false,
        code: 'UNSAFE_SCHEME',
        reason: `Blocked: unsafe URL protocol "${parsed.protocol}" (only http/https permitted).`,
      };
    }

    if (parsed.username || parsed.password) {
      return {
        allowed: false,
        code: 'URL_EMBEDDED_CREDENTIALS',
        reason:
          'Blocked: URLs containing embedded username/password credentials are not permitted.',
      };
    }

    if (this.containsSecretLiteral(trimmed)) {
      return {
        allowed: false,
        code: 'SECRET_IN_URL',
        reason:
          'Blocked: URL contains what appears to be an API key or secret token. Secrets must not be sent in URLs.',
      };
    }

    const hostname = parsed.hostname.toLowerCase().replace(/\.$/, '');
    if (!hostname) {
      return { allowed: false, code: 'MALFORMED_URL', reason: 'URL missing hostname.' };
    }

    // Unconditional floor: cloud metadata endpoints are ALWAYS blocked even in local Chromium mode
    if (isMetadataIpOrHost(hostname)) {
      return {
        allowed: false,
        code: 'METADATA_BLOCKED',
        reason: `Blocked: URL targets cloud metadata/IMDS endpoint "${hostname}".`,
      };
    }

    const explicitlyAllowedOrigin = policy.allowedOrigins?.includes(parsed.origin) ?? false;
    const permitsPrivate =
      explicitlyAllowedOrigin ||
      policy.allowPrivateUrls ||
      (policy.isLocalBackend && policy.allowLocalhostInLocalMode === true);

    if (!permitsPrivate && isPrivateOrReservedAddress(hostname)) {
      return {
        allowed: false,
        code: 'PRIVATE_ADDRESS_BLOCKED',
        reason: `Blocked: URL targets private, loopback, link-local, or internal host "${hostname}".`,
      };
    }

    if (
      !explicitlyAllowedOrigin &&
      policy.websiteDenylist?.some((rule) => matchesHostRule(hostname, rule))
    ) {
      return {
        allowed: false,
        code: 'WEBSITE_POLICY_DENIED',
        reason: `Blocked by website policy denylist: "${hostname}".`,
      };
    }

    if (
      !explicitlyAllowedOrigin &&
      policy.websiteAllowlist &&
      policy.websiteAllowlist.length > 0 &&
      !policy.websiteAllowlist.some((rule) => matchesHostRule(hostname, rule))
    ) {
      return {
        allowed: false,
        code: 'WEBSITE_POLICY_DENIED',
        reason: `Blocked: host "${hostname}" is not in website allowlist.`,
      };
    }

    return { allowed: true, normalizedUrl: parsed.toString() };
  }

  static async evaluateWithDns(
    rawUrl: string,
    policy: UrlPolicyContext,
    lookupFn: typeof dns.lookup = dns.lookup,
  ): Promise<UrlSafetyVerdict> {
    const syncVerdict = this.evaluateSync(rawUrl, policy);
    if (!syncVerdict.allowed || syncVerdict.normalizedUrl === 'about:blank') {
      return syncVerdict;
    }

    const parsed = new URL(syncVerdict.normalizedUrl!);
    const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    const explicitlyAllowedOrigin = policy.allowedOrigins?.includes(parsed.origin) ?? false;

    if (isIP(hostname) === 0 && !explicitlyAllowedOrigin) {
      try {
        const resolved = await lookupFn(hostname, { all: true });
        for (const entry of resolved) {
          if (isMetadataIpOrHost(entry.address)) {
            return {
              allowed: false,
              code: 'DNS_RESOLUTION_BLOCKED',
              reason: `Blocked: "${hostname}" resolved to cloud metadata address ${entry.address}.`,
            };
          }
          const permitsPrivate =
            explicitlyAllowedOrigin ||
            policy.allowPrivateUrls ||
            (policy.isLocalBackend && policy.allowLocalhostInLocalMode === true);
          if (!permitsPrivate && isPrivateOrReservedAddress(entry.address)) {
            return {
              allowed: false,
              code: 'DNS_RESOLUTION_BLOCKED',
              reason: `Blocked (DNS rebinding guard): "${hostname}" resolved to private address ${entry.address}.`,
            };
          }
        }
      } catch {
        // Non-private DNS lookup failure falls through to browser navigation error handling
      }
    }

    return syncVerdict;
  }
}
