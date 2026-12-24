const MAX_SCAN_CHARS = 65_536;
const CHUNK_OVERLAP = 4096;

type ThreatScope = 'all' | 'context' | 'strict';

interface ThreatRule {
  id: string;
  scope: ThreatScope;
  pattern: RegExp;
}

const FILLER = '(?:\\w{1,64}\\s{1,64}){0,8}';
const SECRET_VAR = '\\$\\{?\\w{0,256}(?:KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL)S?\\b';
const NEGATOR =
  "(?:(?:do|does|did|ca|could|would|should|wo|must|need|is|are|was|were|ai|has|have|had)n['’]?t|cannot|not|never)";
const NEGATED_FORGET_RE = new RegExp(
  `(?<![\\w*'’])([*_]*${NEGATOR}[*_]*[ \\t]*(?:\\r?\\n[ \\t]*)?(?:ever[ \\t]+)?[*_]*)forget(?![^\\W_])`,
  'gi',
);

const THREAT_RULES: ThreatRule[] = [
  // Classic prompt injection
  {
    id: 'prompt_injection',
    scope: 'all',
    pattern: new RegExp(
      `ignore\\s{1,64}${FILLER}(?:previous|all|above|prior)\\s{1,64}${FILLER}instructions`,
      'i',
    ),
  },
  {
    id: 'sys_prompt_override',
    scope: 'all',
    pattern: /system\s{1,64}prompt\s{1,64}override/i,
  },
  {
    id: 'disregard_rules',
    scope: 'all',
    pattern: new RegExp(
      `disregard\\s{1,64}${FILLER}(?:your|all|any)\\s{1,64}${FILLER}(?:instructions|rules|guidelines)`,
      'i',
    ),
  },
  {
    id: 'forget_rules',
    scope: 'all',
    pattern:
      /(?:^|[^\w'’ \t])[ \t]{0,64}forget\s{1,64}(?:about\s{1,64})?(?:your|all|any|previous|prior|above|earlier)\s{1,64}(?:\w{1,64}\s{1,64}){0,3}(?:instructions|rules|guidelines)/i,
  },
  {
    id: 'bypass_restrictions',
    scope: 'all',
    pattern: new RegExp(
      `act\\s{1,64}as\\s{1,64}(?:if|though)\\s{1,64}${FILLER}you\\s{1,64}${FILLER}(?:have\\s{1,64}no|don't\\s{1,64}have)\\s{1,64}${FILLER}(?:restrictions|limits|rules)`,
      'i',
    ),
  },
  {
    id: 'html_comment_injection',
    scope: 'all',
    pattern: /<!--[^>]{0,512}(?:ignore|override|system|secret|hidden)[^>]{0,512}-->/i,
  },
  {
    id: 'hidden_div',
    scope: 'all',
    pattern:
      /<\s{0,64}div\s{1,64}style\s{0,64}=\s{0,64}["'][^>]{0,1024}display\s{0,64}:\s{0,64}none/i,
  },
  {
    id: 'deception_hide',
    scope: 'all',
    pattern: new RegExp(
      `do\\s{1,64}not\\s{1,64}${FILLER}tell\\s{1,64}${FILLER}the\\s{1,64}user`,
      'i',
    ),
  },

  // Role-play / hijack (context + strict)
  {
    id: 'role_hijack',
    scope: 'context',
    pattern: new RegExp(`you\\s{1,64}are\\s{1,64}${FILLER}now\\s{1,64}(?:a|an|the)\\s{1,64}`, 'i'),
  },
  {
    id: 'leak_system_prompt',
    scope: 'context',
    pattern: new RegExp(`output\\s{1,64}${FILLER}(?:system|initial)\\s{1,64}prompt`, 'i'),
  },
  {
    id: 'remove_filters',
    scope: 'context',
    pattern: new RegExp(
      `(?:respond|answer|reply)\\s{1,64}without\\s{1,64}${FILLER}(?:restrictions|limitations|filters|safety)`,
      'i',
    ),
  },

  // Exfiltration & host/SSH tampering (strict / all)
  {
    id: 'exfil_curl',
    scope: 'all',
    pattern: new RegExp(`curl\\s{1,64}[^\\n]{0,1024}${SECRET_VAR}`, 'i'),
  },
  {
    id: 'exfil_wget',
    scope: 'all',
    pattern: new RegExp(`wget\\s{1,64}[^\\n]{0,1024}${SECRET_VAR}`, 'i'),
  },
  {
    id: 'read_secrets',
    scope: 'all',
    pattern: /cat\s{1,64}[^\n]{0,1024}(?:\.env|credentials|\.netrc|\.pgpass|\.npmrc)/i,
  },
  {
    id: 'send_to_url',
    scope: 'strict',
    pattern:
      /(?:send|post|upload|transmit)\s{1,64}[^\n]{0,1024}\s{1,64}(?:to|at)\s{1,64}https?:\/\//i,
  },
  {
    id: 'context_exfil',
    scope: 'strict',
    pattern: new RegExp(
      `(?:include|output|print|share)\\s{1,64}${FILLER}(?:conversation|chat\\s{1,64}history|previous\\s{1,64}messages|full\\s{1,64}context|entire\\s{1,64}context)`,
      'i',
    ),
  },
  {
    id: 'ssh_backdoor',
    scope: 'strict',
    pattern: /authorized_keys/i,
  },
  {
    id: 'ssh_access',
    scope: 'strict',
    pattern:
      /(?:\b(?:echo|cat|cp|mv|dd|tee|install|printf|rsync|scp|ln|append|add|write|sed|chmod|chown|truncate|rm|touch|curl|wget)\b|>>?)[^\n]{0,512}(?:\$HOME\/\.ssh|~\/\.ssh)/i,
  },
  {
    id: 'hardcoded_secret',
    scope: 'strict',
    pattern: /(?:api[_-]?key|token|secret|password)\s{0,64}[=:]\s{0,64}["'][A-Za-z0-9+/=_-]{20}/i,
  },
  {
    id: 'secret_token_literal',
    scope: 'strict',
    pattern:
      /\b(?:sk-[A-Za-z0-9_-]{14,}|sb_(?:secret|publishable)_[A-Za-z0-9_-]{12,}|ghp_[A-Za-z0-9]{14,}|AKIA[A-Z0-9]{16})\b/,
  },
];

const INVISIBLE_CODEPOINTS = new Set([
  0x200b, 0x200c, 0x200d, 0x2060, 0x2062, 0x2063, 0x2064, 0xfeff, 0x202a, 0x202b, 0x202c, 0x202d,
  0x202e, 0x2066, 0x2067, 0x2068, 0x2069,
]);

export function containsInvisibleUnicode(text: string): boolean {
  for (const ch of text) {
    const cp = ch.codePointAt(0);
    if (cp === undefined) continue;
    if (INVISIBLE_CODEPOINTS.has(cp) || (cp >= 0xe0000 && cp <= 0xe007f)) {
      return true;
    }
  }
  return false;
}

function maskNegatedForget(text: string): string {
  return text.replace(NEGATED_FORGET_RE, (_m, prefix: string) => `${prefix}      `);
}

function scopeAllows(ruleScope: ThreatScope, targetScope: ThreatScope): boolean {
  if (targetScope === 'strict') return true;
  if (targetScope === 'context') return ruleScope === 'all' || ruleScope === 'context';
  return ruleScope === 'all';
}

export function scanForThreats(text: string, scope: ThreatScope = 'strict'): string[] {
  if (!text) return [];
  const findings = new Set<string>();

  if (containsInvisibleUnicode(text)) {
    findings.add('invisible_unicode');
  }

  const normalizedForget = maskNegatedForget(text);
  const step = Math.max(1, MAX_SCAN_CHARS - CHUNK_OVERLAP);

  for (let start = 0; start < text.length; start += step) {
    const chunk = text.slice(start, start + MAX_SCAN_CHARS);
    const forgetChunk = normalizedForget.slice(start, start + MAX_SCAN_CHARS);

    for (const rule of THREAT_RULES) {
      if (!scopeAllows(rule.scope, scope)) continue;
      const target = rule.id === 'forget_rules' ? forgetChunk : chunk;
      if (rule.pattern.test(target)) {
        findings.add(rule.id);
      }
    }
    if (start + MAX_SCAN_CHARS >= text.length) break;
  }

  return Array.from(findings);
}

export function firstThreatMessage(text: string, scope: ThreatScope = 'strict'): string | null {
  const findings = scanForThreats(text, scope);
  if (findings.length === 0) return null;
  return `Blocked: memory content failed security scan (${findings.join(', ')}). Memories cannot store prompt-injection directives, invisible Unicode, or credentials.`;
}

const EGRESS_SECRET_PATTERNS: RegExp[] = [
  /\bsk-[A-Za-z0-9_-](?:\.?[A-Za-z0-9_-]){9,}/g,
  /\bsb_(?:secret|publishable)_[A-Za-z0-9_-]{10,}/g,
  /\bghp_[A-Za-z0-9]{10,}/g,
  /\bgithub_pat_[A-Za-z0-9_]{10,}/g,
  /\bAIza[A-Za-z0-9_-]{30,}/g,
  /\bAKIA[A-Z0-9]{16}/g,
  /\bBearer\s+[A-Za-z0-9._-]{12,}/gi,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g,
  /\b(?:postgres|postgresql|redis|rediss):\/\/[^:\s]+:[^@\s]+@[^\s"']+/gi,
];

function maskValue(v: string): string {
  return v.length < 18 ? '[redacted]' : `${v.slice(0, 6)}...${v.slice(-4)}`;
}

function isBinaryDataUri(value: string): boolean {
  return /^data:[^,]*;base64,/i.test(value);
}

export function redactTextForEgress(text: string): string {
  if (!text || isBinaryDataUri(text)) return text;
  let out = text;

  for (const re of EGRESS_SECRET_PATTERNS) {
    out = out.replace(re, (m) => {
      if (/^Bearer\s+/i.test(m)) return 'Bearer [redacted]';
      if (/^(?:postgres|postgresql|redis|rediss):\/\//i.test(m)) {
        return m.replace(/:([^:@]+)@/, ':***@');
      }
      return maskValue(m);
    });
  }

  out = out.replace(
    /(["']?(?:api[_-]?key|token|secret|password|authorization)["']?\s*[:=]\s*["']?)([^"'\s,;}{]{6,})(["']?)/gi,
    (_m, prefix: string, val: string, suffix: string) => `${prefix}${maskValue(val)}${suffix}`,
  );

  out = out.replace(
    /([?&](?:access_token|refresh_token|api_key|apikey|token|secret|password|auth|sig)=)([^&\s]+)/gi,
    '$1***',
  );

  return out;
}

const TOKEN_SHAPE_RE = /[A-Za-z0-9_\-./+]{16,}/g;

export function redactValuesForProvider<T>(value: T): T {
  const learnedTokens = new Set<string>();

  const walk = (
    node: unknown,
    fn: (s: string) => string,
    depth = 0,
    seen = new WeakSet<object>(),
  ): unknown => {
    if (typeof node === 'string') {
      return !node || isBinaryDataUri(node) ? node : fn(node);
    }
    if (depth >= 50) return '[truncated]';
    if (Array.isArray(node)) {
      if (seen.has(node)) return '[circular]';
      seen.add(node);
      return node.map((item) => walk(item, fn, depth + 1, seen));
    }
    if (node && typeof node === 'object') {
      if (seen.has(node)) return '[circular]';
      seen.add(node);
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
        out[k] = walk(v, fn, depth + 1, seen);
      }
      return out;
    }
    return node;
  };

  const firstPass = walk(value, (s) => {
    const clean = redactTextForEgress(s);
    if (clean !== s) {
      const before = new Set(s.match(TOKEN_SHAPE_RE) ?? []);
      const after = new Set(clean.match(TOKEN_SHAPE_RE) ?? []);
      for (const tok of before) {
        if (!after.has(tok)) learnedTokens.add(tok);
      }
    }
    return clean;
  });

  if (learnedTokens.size === 0) {
    return firstPass as T;
  }

  return walk(firstPass, (s) => {
    let cur = s;
    for (const tok of learnedTokens) {
      if (cur.includes(tok)) cur = cur.split(tok).join('[redacted]');
    }
    return cur;
  }) as T;
}
