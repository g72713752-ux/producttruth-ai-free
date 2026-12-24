import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import type { MemoryStore } from '../store/memory.store.js';
import type { MemoryToolResponse, PendingMemoryWriteRecord } from '../types.js';

function safeSeg(raw: string): string {
  const segment = raw.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 80) || 'default';
  return segment === '.' || segment === '..' ? segment.replace(/\./g, '_') : segment;
}

export class WriteApprovalStore {
  private readonly filePath: string;

  constructor(params: { dataDir: string; ownerId: string; profileId?: string }) {
    const baseDir = resolve(params.dataDir);
    const filePath = resolve(
      baseDir,
      safeSeg(params.ownerId),
      safeSeg(params.profileId ?? 'default'),
      'memories',
      'pending_approvals.json',
    );
    if (!filePath.startsWith(`${baseDir}${sep}`)) {
      throw new Error('Invalid approval storage path: resolved path escapes dataDir.');
    }
    this.filePath = filePath;
  }

  private readAll(): PendingMemoryWriteRecord[] {
    if (!existsSync(this.filePath)) return [];
    try {
      const parsed = JSON.parse(readFileSync(this.filePath, 'utf8'));
      return Array.isArray(parsed) ? (parsed as PendingMemoryWriteRecord[]) : [];
    } catch {
      return [];
    }
  }

  private writeAll(items: PendingMemoryWriteRecord[]): void {
    const dir = dirname(this.filePath);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const tmp = join(dir, `.tmp-pending-${randomUUID().slice(0, 8)}.json`);
    writeFileSync(tmp, JSON.stringify(items, null, 2), { encoding: 'utf8', mode: 0o600 });
    renameSync(tmp, this.filePath);
  }

  listPending(): PendingMemoryWriteRecord[] {
    return this.readAll();
  }

  async stage(
    store: MemoryStore,
    record: Omit<PendingMemoryWriteRecord, 'id' | 'createdAt'>,
  ): Promise<
    | { staged: true; record: PendingMemoryWriteRecord }
    | { staged: false; error: MemoryToolResponse }
  > {
    const pinnedOps: PendingMemoryWriteRecord['payload']['operations'] = [];

    for (const op of record.payload.operations) {
      if (op.action === 'patch' || op.action === 'remove') {
        const res = await store.resolveEntryForApproval(record.target, op.old_text ?? '');
        if (!res.success) {
          return {
            staged: false,
            error: res.response ?? { success: false, error: 'Failed to pin entry for approval.' },
          };
        }
        pinnedOps.push({ ...op, matched_entry: res.matchedEntry });
      } else {
        pinnedOps.push({ ...op });
      }
    }

    const fullRecord: PendingMemoryWriteRecord = {
      ...record,
      id: `mem-pending-${randomUUID().slice(0, 12)}`,
      payload: {
        target: record.target,
        operations: pinnedOps,
      },
      createdAt: new Date().toISOString(),
    };

    const items = this.readAll();
    items.push(fullRecord);
    this.writeAll(items);
    return { staged: true, record: fullRecord };
  }

  async approve(pendingId: string, store: MemoryStore): Promise<MemoryToolResponse> {
    const items = this.readAll();
    const idx = items.findIndex((i) => i.id === pendingId);
    if (idx === -1) {
      return { success: false, error: `Pending memory write '${pendingId}' not found.` };
    }

    const targetRecord = items[idx]!;
    const result = await store.applyBatch({
      target: targetRecord.payload.target,
      operations: targetRecord.payload.operations,
    });

    if (!result.success) {
      // Preserve pending record when target changed since staging or failed validation
      return result;
    }

    items.splice(idx, 1);
    this.writeAll(items);
    return result;
  }

  reject(pendingId: string): { rejected: boolean; error?: string } {
    const items = this.readAll();
    const idx = items.findIndex((i) => i.id === pendingId);
    if (idx === -1) {
      return { rejected: false, error: `Pending memory write '${pendingId}' not found.` };
    }
    items.splice(idx, 1);
    this.writeAll(items);
    return { rejected: true };
  }
}
