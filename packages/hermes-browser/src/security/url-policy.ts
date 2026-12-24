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

function parseDottedIpv4(raw: string): number[] | null {
  const parts = raw.split('.');
  if (parts.length !== 4) return null;
  const octets = parts.map((part) => Number.parseInt(part, 10));
  if (octets.some((n) => !Number.isFinite(n) || n < 0 || n > 255)) return null;
  return octets;
}

function expandIpv6(raw: string): number[] | null {
  let address = raw.toLowerCase();
  const zoneIdx = address.indexOf('%');
  if (zoneIdx >= 0) address = address.slice(0, zoneIdx);
  const lastColon = address.lastIndexOf(':');
  if (lastColon >= 0 && address.slice(lastColon + 1).includes('.')) {
    const v4 = parseDottedIpv4(address.slice(lastColon + 1));
    if (!v4) return null;
    const hi = ((v4[0]! << 8) | v4[1]!).toString(16);
    const lo = ((v4[2]! << 8) | v4[3]!).toString(16);
    address = `${address.slice(0, lastColon + 1)}${hi}:${lo}`;
  }
  const halves = address.split('::');
  if (halves.length > 2) return null;
  const parseGroups = (part: string): number[] | null => {
    if (!part) return [];
    const groups = part.split(':').map((g) => Number.parseInt(g, 16));
    if (groups.some((n) => !Number.isFinite(n) || n < 0 || n > 0xffff)) return null;
    return groups;
  };
  const left = parseGroups(halves[0] ?? '');
  const right = halves.length === 2 ? parseGroups(halves[1] ?? '') : [];
  if (!left || !right) return null;
  if (halves.length === 2) {
    const fill = 8 - left.length - right.length;
    if (fill < 0) return null;
    return [...left, ...Array.from({ length: fill }, () => 0), ...right];
  }
  return left.length === 8 ? left : null;
}

function embeddedIpv4FromIpv6(groups: number[]): string | null {
  // ::ffff:a.b.c.d (IPv4-mapped) and ::a.b.c.d (IPv4-compatible, including :: and ::1)
  if (groups.length !== 8) return null;
  if (!groups.slice(0, 5).every((g) => g === 0)) return null;
  if (groups[5] !== 0 && groups[5] !== 0xffff) return null;
  const hi = groups[6]!;
  const lo = groups[7]!;
  return [(hi >>> 8) & 0xff, hi & 0xff, (lo >>> 8) & 0xff, lo & 0xff].join('.');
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
  let ipCandidate = numeric ?? clean;
  if (isIP(ipCandidate) === 6) {
    const groups = expandIpv6(ipCandidate);
    if (groups) {
      const mapped = embeddedIpv4FromIpv6(groups);
      if (mapped) {
        ipCandidate = mapped;
      } else if (ipCandidate.startsWith('fe80:') || ipCandidate.startsWith('fd00:ec2::')) {
        return true;
      }
    }
  }
  if (isIP(ipCandidate) === 4) {
    const [a = 0, b = 0] = ipCandidate.split('.').map((n) => Number.parseInt(n, 10));
    // 169.254.0.0/16 link-local / cloud IMDS
    if (a === 169 && b === 254) return true;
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
  let ipCandidate = numeric ?? clean;
  const version = isIP(ipCandidate);
  if (version === 0) return false;

  if (version === 6) {
    const groups = expandIpv6(ipCandidate);
    if (!groups) return true;
    const mapped = embeddedIpv4FromIpv6(groups);
    if (mapped) {
      ipCandidate = mapped;
    } else {
      const g0 = groups[0]!;
      if ((g0 & 0xffc0) === 0xfe80) return true; // link-local fe80::/10
      if ((g0 & 0xffc0) === 0xfec0) return true; // site-local fec0::/10
      if ((g0 & 0xfe00) === 0xfc00) return true; // unique-local fc00::/7
      if (g0 === 0x64 && groups[1] === 0xff9b && groups.slice(2, 6).every((g) => g === 0))
        return true; // NAT64 well-known prefix
      return false;
    }
  }

  const [a = 0, b = 0, c = 0] = ipCandidate.split('.').map((n) => Number.parseInt(n, 10));
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 192 && b === 0 && c === 0) return true; // 192.0.0.0/24 IETF assignments
  if (a === 192 && b === 0 && c === 2) return true; // TEST-NET-1
  if (a === 198 && (b === 18 || b === 19)) return true; // benchmarking 198.18.0.0/15
  if (a === 198 && b === 51 && c === 100) return true; // TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return true; // TEST-NET-3
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64.0.0/10
  if (a >= 224) return true;
  return false;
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

  static evaluateResolvedAddress(
    address: string,
    rawUrl: string,
    policy: UrlPolicyContext,
  ): UrlSafetyVerdict {
    const parsed = new URL(rawUrl);
    const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (isMetadataIpOrHost(address)) {
      return {
        allowed: false,
        code: 'DNS_RESOLUTION_BLOCKED',
        reason: `Blocked: "${hostname}" resolved to cloud metadata address ${address}.`,
      };
    }
    const explicitlyAllowedOrigin = policy.allowedOrigins?.includes(parsed.origin) ?? false;
    const permitsPrivate =
      explicitlyAllowedOrigin ||
      policy.allowPrivateUrls ||
      (policy.isLocalBackend && policy.allowLocalhostInLocalMode === true);
    if (!permitsPrivate && isPrivateOrReservedAddress(address)) {
      return {
        allowed: false,
        code: 'DNS_RESOLUTION_BLOCKED',
        reason: `Blocked (DNS rebinding guard): "${hostname}" resolved to private address ${address}.`,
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

    if (isIP(hostname) === 0) {
      let resolved: Array<{ address: string; family: number }>;
      try {
        resolved = await lookupFn(hostname, { all: true });
      } catch {
        // Fail closed: an unresolvable or erroring DNS lookup must never permit a request.
        return {
          allowed: false,
          code: 'DNS_RESOLUTION_BLOCKED',
          reason: `Blocked: DNS resolution failed for "${hostname}".`,
        };
      }
      if (!resolved || resolved.length === 0) {
        return {
          allowed: false,
          code: 'DNS_RESOLUTION_BLOCKED',
          reason: `Blocked: DNS resolution returned no addresses for "${hostname}".`,
        };
      }
      for (const entry of resolved) {
        const addressVerdict = this.evaluateResolvedAddress(
          entry.address,
          syncVerdict.normalizedUrl!,
          policy,
        );
        if (!addressVerdict.allowed) return addressVerdict;
      }
    }

    return syncVerdict;
  }
}
