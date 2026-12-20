import type { Marketplace } from '@producttruth/shared-contracts';
import type {
  MemoryLifecycleState,
  MemoryType,
  RawMem0SearchItem,
  ScrapingMemory,
} from './mem0.types.js';

const SECRET_AND_PII_PATTERNS: Array<[RegExp, string]> = [
  [/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [REDACTED]'],
  [/\b(?:sk|sb_secret|sb_publishable|bb|gQ)[A-Za-z0-9_-]{12,}/g, '[REDACTED_TOKEN]'],
  [/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[REDACTED_EMAIL]'],
  [/cookie\s*[:=]\s*[^\s;]+/gi, 'cookie=[REDACTED]'],
  [/authorization\s*[:=]\s*[^\s;]+/gi, 'authorization=[REDACTED]'],
];

const PROMPT_INJECTION_PATTERNS: RegExp[] = [
  /ignore\s+(?:all\s+)?previous\s+instructions/gi,
  /<\s*\/?\s*(?:system|script|iframe|object|embed)\b[^>]*>/gi,
  /javascript\s*:/gi,
  /\b(?:eval|Function|document\.cookie|window\.location)\b/gi,
];

export function redactAndSanitizeMemoryText(raw: string, maxLength = 800): string {
  let clean = Array.from(raw)
    .map((ch) => {
      const code = ch.charCodeAt(0);
      return code < 32 || code === 127 ? ' ' : ch;
    })
    .join('')
    .trim();
  for (const [pattern, replacement] of SECRET_AND_PII_PATTERNS) {
    clean = clean.replace(pattern, replacement);
  }
  for (const inj of PROMPT_INJECTION_PATTERNS) {
    clean = clean.replace(inj, '[FILTERED]');
  }
  return clean.slice(0, maxLength).trim();
}

export function isSafeCssSelectorSyntax(selector: string): boolean {
  const trimmed = selector.trim();
  if (!trimmed || trimmed.length > 180) return false;
  if (/[\r\n<`]|javascript:|eval\(|expression\(|on\w+\s*=/i.test(trimmed)) {
    return false;
  }
  // Must resemble valid DOM selector tokens (tag, id, class, attribute brackets, combinators)
  return /^[A-Za-z0-9_.*#[\]="'~:^$|()\s>,+_-]+$/.test(trimmed);
}

const VALID_MEMORY_TYPES = new Set<MemoryType>([
  'selector',
  'extraction_strategy',
  'failure',
  'recovery',
  'page_structure',
  'performance',
]);

const VALID_STATES = new Set<MemoryLifecycleState>([
  'UNVERIFIED',
  'CANDIDATE',
  'TESTED',
  'VERIFIED',
  'ACTIVE',
  'REJECTED',
]);

export function normalizeLifecycleState(raw: unknown): MemoryLifecycleState {
  if (typeof raw === 'string') {
    const upper = raw.toUpperCase() as MemoryLifecycleState;
    if (VALID_STATES.has(upper)) return upper;
  }
  return 'UNVERIFIED';
}

export function normalizeRawMem0Item(
  item: RawMem0SearchItem,
  expectedMarketplace: Marketplace,
): ScrapingMemory | null {
  const meta = item.metadata ?? {};
  const marketplaceRaw =
    typeof meta.marketplace === 'string' ? meta.marketplace.toLowerCase() : expectedMarketplace;
  if (marketplaceRaw !== expectedMarketplace) {
    // Enforce strict marketplace isolation
    return null;
  }

  const memTypeRaw = typeof meta.memoryType === 'string' ? meta.memoryType : 'extraction_strategy';
  const memoryType: MemoryType = VALID_MEMORY_TYPES.has(memTypeRaw as MemoryType)
    ? (memTypeRaw as MemoryType)
    : 'extraction_strategy';

  const selectorRaw = typeof meta.selector === 'string' ? meta.selector.trim() : undefined;
  const selector = selectorRaw && isSafeCssSelectorSyntax(selectorRaw) ? selectorRaw : undefined;

  const verificationStatus = normalizeLifecycleState(meta.verificationStatus);
  const rawConfidence = typeof meta.confidence === 'number' ? meta.confidence : 0.4;
  const confidence = Math.max(0, Math.min(1, Number.isFinite(rawConfidence) ? rawConfidence : 0.4));

  const evidenceArr = Array.isArray(meta.evidence)
    ? meta.evidence
        .filter((e): e is string => typeof e === 'string' && e.length > 0)
        .slice(0, 5)
        .map((e) => redactAndSanitizeMemoryText(e, 240))
    : [];

  return {
    id: item.id,
    marketplace: expectedMarketplace,
    pageType: typeof meta.pageType === 'string' ? meta.pageType : 'UNKNOWN',
    memoryType,
    fieldName: typeof meta.fieldName === 'string' ? meta.fieldName : undefined,
    selector,
    strategyName: typeof meta.strategyName === 'string' ? meta.strategyName : undefined,
    title: redactAndSanitizeMemoryText(
      typeof meta.title === 'string' ? meta.title : item.memory.slice(0, 80),
      160,
    ),
    description: redactAndSanitizeMemoryText(item.memory, 600),
    evidence: evidenceArr,
    sourceRunId: typeof meta.sourceRunId === 'string' ? meta.sourceRunId : 'unknown',
    confidence,
    verificationStatus,
    successCount: typeof meta.successCount === 'number' ? Math.max(0, meta.successCount) : 0,
    failureCount: typeof meta.failureCount === 'number' ? Math.max(0, meta.failureCount) : 0,
    extractionVersion:
      typeof meta.extractionVersion === 'string' ? meta.extractionVersion : undefined,
    similarity: typeof item.score === 'number' ? item.score : undefined,
    createdAt: item.createdAt ?? new Date().toISOString(),
    updatedAt: item.updatedAt ?? item.createdAt ?? new Date().toISOString(),
  };
}
