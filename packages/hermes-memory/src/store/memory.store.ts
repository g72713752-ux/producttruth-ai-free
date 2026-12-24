import { randomUUID } from 'node:crypto';
import {
  chmodSync,
  closeSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { firstThreatMessage, scanForThreats } from '../security/threat-scanner.js';
import type {
  MemoryAction,
  MemoryStoreConfig,
  MemoryTarget,
  MemoryToolResponse,
} from '../types.js';

export const ENTRY_DELIMITER = '\n§\n';
export const DEFAULT_MEMORY_CHAR_LIMIT = 2200;
export const DEFAULT_USER_CHAR_LIMIT = 1375;

export const MEMORY_BLOCK_HEADERS: Record<MemoryTarget, string> = {
  memory: 'MEMORY (your personal notes)',
  user: 'USER PROFILE (who the user is)',
};

const MATCH_FOLD_MAP: Record<string, string> = {
  '"': "'",
  '`': "'",
  '\u2018': "'",
  '\u2019': "'",
  '\u201a': "'",
  '\u201b': "'",
  '\u201c': "'",
  '\u201d': "'",
  '\u201e': "'",
  '\u201f': "'",
  '\u2010': '-',
  '\u2011': '-',
  '\u2012': '-',
  '\u2013': '-',
  '\u2014': '-',
  '\u2015': '-',
  '\u2212': '-',
};

function normalizeForMatch(text: string): string {
  let folded = String(text).replace(/\\n/g, ' ');
  for (const [k, v] of Object.entries(MATCH_FOLD_MAP)) {
    if (folded.includes(k)) folded = folded.split(k).join(v);
  }
  return folded.trim().replace(/\s+/g, ' ');
}

function substringMatches(entries: string[], oldText: string): number[] {
  const exact = entries.map((e, i) => (e.includes(oldText) ? i : -1)).filter((i) => i >= 0);
  if (exact.length > 0) return exact;

  const needle = normalizeForMatch(oldText);
  if (!/[A-Za-z0-9]/.test(needle)) return [];
  return entries
    .map((e, i) => (normalizeForMatch(e).includes(needle) ? i : -1))
    .filter((i) => i >= 0);
}

export function findUniqueEntryMatch(
  entries: string[],
  oldText: string,
): { index: number | null; ambiguous: boolean } {
  const exactWhole = entries.map((e, i) => (e === oldText ? i : -1)).filter((i) => i >= 0);
  const matches = exactWhole.length > 0 ? exactWhole : substringMatches(entries, oldText);
  const distinctTexts = new Set(matches.map((idx) => entries[idx]!));
  if (distinctTexts.size > 1) {
    return { index: null, ambiguous: true };
  }
  return { index: matches[0] ?? null, ambiguous: false };
}

function countOccurrences(text: string, span: string): number {
  if (!span) return 0;
  let count = 0;
  for (let i = 0; i <= text.length - span.length; i++) {
    if (text.startsWith(span, i)) count++;
  }
  return count;
}

function closestEntriesFor(entries: string[], needle: string): string[] {
  const words = new Set(needle.toLowerCase().match(/\w+/g) ?? []);
  if (words.size === 0) return [];
  const scored = entries
    .map((e, idx) => {
      const ew = new Set(e.toLowerCase().match(/\w+/g) ?? []);
      let shared = 0;
      for (const w of words) {
        if (ew.has(w)) shared++;
      }
      return { score: shared / words.size, idx };
    })
    .filter((x) => x.score >= 0.3)
    .sort((a, b) => b.score - a.score || a.idx - b.idx);
  return scored.slice(0, 3).map((x) => entries[x.idx]!);
}

function safeOwnerSegment(raw: string): string {
  const segment = raw.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 80) || 'default';
  return segment === '.' || segment === '..' ? segment.replace(/\./g, '_') : segment;
}

function atomicWriteText(targetPath: string, content: string): void {
  const dir = dirname(targetPath);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmpPath = join(dir, `.tmp-${process.pid}-${randomUUID().slice(0, 8)}`);
  writeFileSync(tmpPath, content, { encoding: 'utf8', mode: 0o600 });
  renameSync(tmpPath, targetPath);
  try {
    chmodSync(targetPath, 0o600);
  } catch {
    // Windows NTFS
  }
}

export class MemoryStore {
  readonly memoryDir: string;
  readonly memoryCharLimit: number;
  readonly userCharLimit: number;
  readonly memoryEnabled: boolean;
  readonly userProfileEnabled: boolean;

  private memoryEntries: string[] = [];
  private userEntries: string[] = [];
  private snapshot: Record<MemoryTarget, string> = { memory: '', user: '' };
  private consolidationFailures = 0;
  private static readonly MAX_CONSOLIDATION_FAILURES_PER_TURN = 3;

  constructor(private readonly config: MemoryStoreConfig) {
    this.memoryCharLimit = config.memoryCharLimit ?? DEFAULT_MEMORY_CHAR_LIMIT;
    this.userCharLimit = config.userCharLimit ?? DEFAULT_USER_CHAR_LIMIT;
    this.memoryEnabled = config.memoryEnabled ?? true;
    this.userProfileEnabled = config.userProfileEnabled ?? true;

    const ownerSeg = safeOwnerSegment(config.ownerId);
    const profileSeg = safeOwnerSegment(config.profileId ?? 'default');
    const baseDir = resolve(config.dataDir);
    const memoryDir = resolve(baseDir, ownerSeg, profileSeg, 'memories');
    if (memoryDir !== baseDir && !memoryDir.startsWith(`${baseDir}${sep}`)) {
      throw new Error('Invalid memory storage path: resolved path escapes dataDir.');
    }
    this.memoryDir = memoryDir;
  }

  targetEnabled(target: MemoryTarget): boolean {
    return target === 'user' ? this.userProfileEnabled : this.memoryEnabled;
  }

  resetTurnFailureCount(): void {
    this.consolidationFailures = 0;
  }

  pathFor(target: MemoryTarget): string {
    return join(this.memoryDir, target === 'user' ? 'USER.md' : 'MEMORY.md');
  }

  limitFor(target: MemoryTarget): number {
    return target === 'user' ? this.userCharLimit : this.memoryCharLimit;
  }

  entriesFor(target: MemoryTarget): string[] {
    return target === 'user' ? [...this.userEntries] : [...this.memoryEntries];
  }

  usedCharsFor(target: MemoryTarget): number {
    const entries = target === 'user' ? this.userEntries : this.memoryEntries;
    return entries.length === 0 ? 0 : entries.join(ENTRY_DELIMITER).length;
  }

  usageString(target: MemoryTarget): string {
    return `${this.usedCharsFor(target).toLocaleString('en-US')}/${this.limitFor(target).toLocaleString('en-US')}`;
  }

  getFrozenSnapshot(target: MemoryTarget): string {
    return this.snapshot[target];
  }

  private renderBlock(target: MemoryTarget, entries: string[]): string {
    if (entries.length === 0) return '';
    const limit = this.limitFor(target);
    const joined = entries.join(ENTRY_DELIMITER);
    const pct = Math.min(100, Math.round((joined.length / Math.max(1, limit)) * 100));
    const header = `${MEMORY_BLOCK_HEADERS[target]} [${pct}% — ${joined.length.toLocaleString('en-US')}/${limit.toLocaleString('en-US')} chars]`;
    const rule = '═'.repeat(46);
    return `${rule}\n${header}\n${rule}\n${joined}`;
  }

  private readRawEntriesFromDisk(filePath: string): string[] {
    if (!existsSync(filePath)) return [];
    const content = readFileSync(filePath, 'utf8');
    if (!content.trim()) return [];
    const parts = content
      .split(/\n§\n/)
      .map((e) => e.trim())
      .filter(Boolean);
    // Order-preserving deduplication
    return Array.from(new Set(parts));
  }

  loadFromDisk(): void {
    mkdirSync(this.memoryDir, { recursive: true, mode: 0o700 });
    try {
      chmodSync(this.memoryDir, 0o700);
    } catch {
      // Windows NTFS
    }

    for (const target of ['memory', 'user'] as const) {
      if (!this.targetEnabled(target)) {
        if (target === 'user') this.userEntries = [];
        else this.memoryEntries = [];
        this.snapshot[target] = '';
        continue;
      }

      const filePath = this.pathFor(target);
      const entries = this.readRawEntriesFromDisk(filePath);
      if (target === 'user') this.userEntries = entries;
      else this.memoryEntries = entries;

      // Sanitize threat patterns ONLY in the injected snapshot; preserve raw text so user/agent can remove
      const sanitizedForSnapshot = entries.map((entry) => {
        if (entry.startsWith('[BLOCKED:')) return entry;
        const findings = scanForThreats(entry, 'strict');
        if (findings.length === 0) return entry;
        return `[BLOCKED: ${target === 'user' ? 'USER.md' : 'MEMORY.md'} entry contained threat pattern(s): ${findings.join(', ')}. Removed from system prompt; use memory(action='remove', target='${target}') to delete.]`;
      });

      this.snapshot[target] = this.renderBlock(target, sanitizedForSnapshot);
    }
  }

  private async withFileLock<T>(target: MemoryTarget, fn: () => T): Promise<T> {
    mkdirSync(this.memoryDir, { recursive: true, mode: 0o700 });
    const lockPath = `${this.pathFor(target)}.lock`;
    const deadline = Date.now() + 5000;

    while (true) {
      try {
        const fd = openSync(lockPath, 'wx', 0o600);
        try {
          return fn();
        } finally {
          closeSync(fd);
          try {
            unlinkSync(lockPath);
          } catch {
            // ignore
          }
        }
      } catch (err) {
        const code = (err as { code?: string }).code;
        if (code === 'EEXIST') {
          if (Date.now() > deadline) {
            throw new Error(`Timed out acquiring memory lock for ${target}.`, { cause: err });
          }
          await new Promise((r) => setTimeout(r, 20));
          continue;
        }
        throw err;
      }
    }
  }

  private guardExistingFileBeforeFlush(target: MemoryTarget): MemoryToolResponse | null {
    const filePath = this.pathFor(target);
    if (!existsSync(filePath)) return null;

    let onDiskEntries: string[];
    try {
      onDiskEntries = this.readRawEntriesFromDisk(filePath);
    } catch {
      return {
        success: false,
        error: `Refusing to write ${target}: existing file on disk is unreadable or corrupt; nothing was overwritten.`,
      };
    }

    const limit = this.limitFor(target);
    const oversized = onDiskEntries.find((e) => e.length > limit);
    if (oversized) {
      const bakPath = `${filePath}.${Date.now()}.bak`;
      try {
        copyFileSync(filePath, bakPath);
      } catch {
        // best effort backup
      }
      return {
        success: false,
        drift_backup: bakPath,
        error: `Refusing to write ${target}: file on disk contains non-delimited content exceeding ${limit} chars. Saved backup to ${bakPath}.`,
      };
    }
    return null;
  }

  private wrapConsolidationFailure(resp: MemoryToolResponse): MemoryToolResponse {
    this.consolidationFailures++;
    if (this.consolidationFailures <= MemoryStore.MAX_CONSOLIDATION_FAILURES_PER_TURN) {
      return resp;
    }
    return {
      success: false,
      done: true,
      error: `Memory consolidation failed ${this.consolidationFailures} times this turn. Stop retrying memory calls and proceed with your reply.`,
    };
  }

  async resolveEntryForApproval(
    target: MemoryTarget,
    oldText: string,
  ): Promise<{ success: boolean; matchedEntry?: string; response?: MemoryToolResponse }> {
    return this.withFileLock(target, () => {
      const entries = this.readRawEntriesFromDisk(this.pathFor(target));
      const { index, ambiguous } = findUniqueEntryMatch(entries, oldText);
      if (ambiguous) {
        return {
          success: false,
          response: {
            success: false,
            error: `Substring '${oldText}' matched multiple entries in ${target}; provide a more specific old_text.`,
            current_entries: entries,
          },
        };
      }
      if (index === null) {
        return {
          success: false,
          response: {
            success: false,
            error: `No entry matched '${oldText}' in ${target}.`,
            closest_entries: closestEntriesFor(entries, oldText),
            current_entries: entries,
          },
        };
      }
      return { success: true, matchedEntry: entries[index]! };
    });
  }

  async applyBatch(params: {
    target: MemoryTarget;
    operations: Array<{
      action: MemoryAction;
      content?: string;
      old_text?: string;
      matched_entry?: string;
    }>;
  }): Promise<MemoryToolResponse> {
    const { target, operations } = params;

    if (!this.targetEnabled(target)) {
      return {
        success: false,
        error: `The '${target}' memory store is disabled in configuration.`,
      };
    }

    if (!Array.isArray(operations) || operations.length === 0) {
      return { success: false, error: 'operations array must contain at least one operation.' };
    }

    return this.withFileLock(target, () => {
      const guardErr = this.guardExistingFileBeforeFlush(target);
      if (guardErr) return guardErr;

      // Always re-read latest entries under lock so concurrent writers never lose updates
      const working = this.readRawEntriesFromDisk(this.pathFor(target));
      const limit = this.limitFor(target);
      let duplicateSkipped = 0;

      for (const op of operations) {
        if (op.action === 'view') {
          continue;
        }
        if (op.action === 'add') {
          const content = (op.content ?? '').trim();
          if (!content) {
            return { success: false, error: "Content is required for 'add' action." };
          }
          if (content.includes(ENTRY_DELIMITER)) {
            return {
              success: false,
              error: 'Memory content cannot contain the internal entry delimiter.',
            };
          }
          const threat = firstThreatMessage(content, 'strict');
          if (threat) {
            return { success: false, error: threat };
          }
          if (working.includes(content)) {
            duplicateSkipped++;
            continue;
          }
          working.push(content);
          continue;
        }

        const oldText = (op.old_text ?? '').trim();
        if (!oldText) {
          return this.wrapConsolidationFailure({
            success: false,
            error: `'${op.action}' needs old_text -- a short unique substring of the entry to ${op.action}.`,
            current_entries: [...working],
            usage: this.usageString(target),
          });
        }

        let targetIdx: number;
        if (op.matched_entry !== undefined) {
          const pinnedIdx = working.indexOf(op.matched_entry);
          if (pinnedIdx === -1) {
            return {
              success: false,
              error: `Entry changed since it was staged, so this write was not applied: '${op.matched_entry}' is no longer in memory as reviewed.`,
            };
          }
          targetIdx = pinnedIdx;
        } else {
          const matched = findUniqueEntryMatch(working, oldText);
          if (matched.ambiguous) {
            return {
              success: false,
              error: `Multiple entries matched '${oldText}'. Provide a more specific unique substring.`,
              current_entries: [...working],
            };
          }
          if (matched.index === null) {
            return this.wrapConsolidationFailure({
              success: false,
              error: `No entry matched '${oldText}'. Retry with old_text copied verbatim from current_entries.`,
              closest_entries: closestEntriesFor(working, oldText),
              current_entries: [...working],
            });
          }
          targetIdx = matched.index;
        }

        if (op.action === 'remove') {
          working.splice(targetIdx, 1);
          continue;
        }

        // action === 'patch'
        const newText = (op.content ?? '').trim();
        if (!newText) {
          return {
            success: false,
            error:
              "content is required for 'patch'. To delete a whole entry use 'remove'; to drop a smaller span patch a longer span.",
          };
        }
        if (newText.includes(ENTRY_DELIMITER)) {
          return {
            success: false,
            error: 'Memory content cannot contain the internal entry delimiter.',
          };
        }
        const entry = working[targetIdx]!;
        let replaceSpan = oldText;
        if (!entry.includes(oldText)) {
          // Typography/whitespace folded match fallback: find exact equivalent if normalized equals
          if (normalizeForMatch(entry) === normalizeForMatch(oldText)) {
            replaceSpan = entry;
          } else {
            return {
              success: false,
              error: `Span '${oldText}' could not be patched cleanly inside matched entry; copy exact characters from current_entries.`,
              current_entries: [...working],
            };
          }
        }
        const occurrences = countOccurrences(entry, replaceSpan);
        if (occurrences > 1) {
          return {
            success: false,
            error: `'${oldText}' appears ${occurrences} times in the matched entry; include more surrounding text so old_text occurs once.`,
          };
        }
        const patched = entry.replace(replaceSpan, () => newText);
        if (patched === entry) {
          return {
            success: false,
            error: `Patch is a no-op: '${oldText}' -> '${newText}' leaves entry unchanged.`,
          };
        }
        const threat = firstThreatMessage(patched, 'strict');
        if (threat) {
          return { success: false, error: threat };
        }
        // Deduplicate if patch made entry identical to another existing entry
        working[targetIdx] = patched;
      }

      const deduped = Array.from(new Set(working));
      const finalSerialized = deduped.join(ENTRY_DELIMITER);

      if (finalSerialized.length > limit) {
        const overflow = finalSerialized.length - limit;
        return this.wrapConsolidationFailure({
          success: false,
          error: `Memory would reach ${finalSerialized.length.toLocaleString('en-US')}/${limit.toLocaleString('en-US')} chars (exceeds limit by ${overflow.toLocaleString('en-US')} chars). Retry as ONE 'operations' batch removing or shortening stale entries in current_entries to free at least ${overflow} chars.`,
          current_entries: this.entriesFor(target),
          usage: this.usageString(target),
          usedChars: this.usedCharsFor(target),
          limitChars: limit,
        });
      }

      // Atomic flush to disk
      const filePath = this.pathFor(target);
      atomicWriteText(filePath, finalSerialized);
      if (target === 'user') this.userEntries = deduped;
      else this.memoryEntries = deduped;

      const msg =
        duplicateSkipped > 0 && operations.length === duplicateSkipped
          ? 'Entry already exists in memory (no duplicate added).'
          : `Updated ${target} store successfully.`;

      return {
        success: true,
        target,
        message: msg,
        usage: this.usageString(target),
        usedChars: finalSerialized.length,
        limitChars: limit,
        current_entries: [...deduped],
      };
    });
  }
}
