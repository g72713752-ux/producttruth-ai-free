import type { MemoryLifecycleState, ScrapingMemory } from './mem0.types.js';
import type { Mem0WriterService } from './mem0.writer.js';

export interface RetentionPolicyOptions {
  maxUnverifiedAgeDays: number;
  deleteRejected: boolean;
}

export class MemoryRetentionService {
  constructor(
    private readonly writer: Mem0WriterService,
    private readonly policy: RetentionPolicyOptions = {
      maxUnverifiedAgeDays: 14,
      deleteRejected: true,
    },
  ) {}

  shouldRetain(memory: ScrapingMemory, nowMs = Date.now()): { retain: boolean; reason?: string } {
    if (this.policy.deleteRejected && memory.verificationStatus === 'REJECTED') {
      return { retain: false, reason: 'REJECTED_MEMORY' };
    }

    const lowTrust: MemoryLifecycleState[] = ['UNVERIFIED', 'CANDIDATE'];
    if (lowTrust.includes(memory.verificationStatus)) {
      const updatedMs = Date.parse(memory.updatedAt || memory.createdAt);
      if (Number.isFinite(updatedMs)) {
        const ageDays = (nowMs - updatedMs) / 86_400_000;
        if (ageDays > this.policy.maxUnverifiedAgeDays) {
          return { retain: false, reason: 'STALE_UNVERIFIED_CANDIDATE' };
        }
      }
    }

    return { retain: true };
  }

  async pruneMemories(
    memories: ScrapingMemory[],
    nowMs = Date.now(),
  ): Promise<{
    deletedIds: string[];
    retainedCount: number;
  }> {
    const deletedIds: string[] = [];
    let retainedCount = 0;

    for (const mem of memories) {
      const check = this.shouldRetain(mem, nowMs);
      if (check.retain) {
        retainedCount++;
        continue;
      }
      try {
        await this.writer.deleteMemory(mem.id);
        deletedIds.push(mem.id);
      } catch {
        // Failed deletion means the memory is still present; do not report it as deleted.
        retainedCount++;
      }
    }

    return { deletedIds, retainedCount };
  }
}
