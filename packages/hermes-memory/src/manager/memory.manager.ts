import { join } from 'node:path';
import { WriteApprovalStore } from '../approval/write-approval.store.js';
import { buildMemoryContextBlock, fenceRecalledContext } from '../context/memory.context.js';
import { redactTextForEgress, redactValuesForProvider } from '../security/threat-scanner.js';
import { MemoryStore } from '../store/memory.store.js';
import type {
  ExternalMemoryProvider,
  ExternalMemoryToolSchema,
  MemoryAction,
  MemoryStoreConfig,
  MemoryTarget,
  MemoryToolResponse,
  PendingMemoryWriteRecord,
  RecallStatus,
} from '../types.js';

const TRIVIAL_PROMPT_RE =
  /^(yes|no|ok|okay|sure|thanks|thank you|y|n|yep|nope|yeah|nah|hi|hey|hello|yo|sup|continue|go ahead|do it|proceed|got it|cool|nice|great|done|next|lgtm|k)[\s!?.:;,"'~\u2018\u2019\u201c\u201d\u2014\u2013\u2026()[\]{}<>*&^%$#@!+=`\u00a0]*$/i;

export function isTrivialPrompt(text?: string | null): boolean {
  const stripped = (text ?? '').trim();
  if (!stripped || stripped.startsWith('/')) return true;
  return TRIVIAL_PROMPT_RE.test(stripped);
}

interface StuckCallGateState {
  inFlight: number;
  overdueStuck: number;
  lastSuccessAt: number;
  circuitClosedUntil: number;
  lastProbeAt: number;
}

const MAX_STUCK_CALLS = 4;
const MAX_INFLIGHT_CALLS = 16;
const PROBE_INTERVAL_MS = 60_000;
const STUCK_CALL_DEADLINE_MS = 30_000;
const PREFETCH_TIMEOUT_MS = 8_000;
const DRAIN_TIMEOUT_MS = 5_000;

export interface MemoryManagerOptions {
  storeConfig: MemoryStoreConfig;
  externalProvider?: ExternalMemoryProvider | null;
  prefetchTimeoutMs?: number;
  drainTimeoutMs?: number;
  onNotice?: (notice: {
    provider: string;
    message: string;
    level: 'info' | 'warning' | 'error';
  }) => void;
}

/**
 * Per-(ownerId, profileId) memory coordinator.
 * Keeps built-in MEMORY.md / USER.md always active and binds at most ONE
 * isolated external MemoryProvider instance to this owner/profile.
 */
export class MemoryManager {
  readonly store: MemoryStore;
  readonly approvalStore: WriteApprovalStore;
  readonly ownerId: string;
  readonly profileId: string;

  private readonly externalProvider: ExternalMemoryProvider | null;
  private readonly prefetchTimeoutMs: number;
  private readonly drainTimeoutMs: number;
  private readonly onNotice?: MemoryManagerOptions['onNotice'];

  private initialized = false;
  private externalHealthy = false;
  private unavailabilityNotified = false;
  private lastPrefetchResult: string | null = null;
  private pendingPrefetch: Promise<string | null> | null = null;
  private pendingBackgroundSyncs = new Set<Promise<void>>();
  private gate: StuckCallGateState = {
    inFlight: 0,
    overdueStuck: 0,
    lastSuccessAt: Date.now(),
    circuitClosedUntil: 0,
    lastProbeAt: 0,
  };

  // Track active provider instances globally only to reject accidental cross-owner sharing
  private static readonly providerBindings = new WeakMap<
    ExternalMemoryProvider,
    { ownerId: string; profileId: string }
  >();

  constructor(options: MemoryManagerOptions) {
    this.ownerId = options.storeConfig.ownerId;
    this.profileId = options.storeConfig.profileId ?? 'default';
    this.store = new MemoryStore(options.storeConfig);
    this.approvalStore = new WriteApprovalStore({
      dataDir: options.storeConfig.dataDir,
      ownerId: this.ownerId,
      profileId: this.profileId,
    });
    this.prefetchTimeoutMs = options.prefetchTimeoutMs ?? PREFETCH_TIMEOUT_MS;
    this.drainTimeoutMs = options.drainTimeoutMs ?? DRAIN_TIMEOUT_MS;
    this.onNotice = options.onNotice;

    if (options.externalProvider) {
      const prev = MemoryManager.providerBindings.get(options.externalProvider);
      if (prev && (prev.ownerId !== this.ownerId || prev.profileId !== this.profileId)) {
        throw new Error(
          `ExternalMemoryProvider "${options.externalProvider.name}" is already bound to another owner/profile (${prev.ownerId}/${prev.profileId}); refusing shared provider instance.`,
        );
      }
      MemoryManager.providerBindings.set(options.externalProvider, {
        ownerId: this.ownerId,
        profileId: this.profileId,
      });
      this.externalProvider = options.externalProvider;
    } else {
      this.externalProvider = null;
    }
  }

  async initialize(
    sessionId: string,
    opts?: { resumed?: boolean; messageCount?: number },
  ): Promise<void> {
    this.store.loadFromDisk();

    if (this.externalProvider) {
      if (!this.externalProvider.isAvailable()) {
        this.externalHealthy = false;
        this.notifyUnavailableOnce(
          this.externalProvider.name,
          `External memory provider "${this.externalProvider.displayName}" is not configured or unavailable; built-in memory remains active.`,
        );
      } else {
        try {
          await this.externalProvider.initialize({
            ownerId: this.ownerId,
            profileId: this.profileId,
            sessionId,
            storageDir: join(
              this.store.memoryDir,
              'providers',
              this.externalProvider.name.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 64) ||
                'provider',
            ),
            resumed: opts?.resumed,
            messageCount: opts?.messageCount,
            onNotice: this.onNotice,
          });
          this.externalHealthy = true;
        } catch (err) {
          this.externalHealthy = false;
          this.notifyUnavailableOnce(
            this.externalProvider.name,
            `External memory provider "${this.externalProvider.displayName}" failed to initialize (${err instanceof Error ? err.message : String(err)}); built-in memory remains active.`,
          );
        }
      }
    }

    this.initialized = true;
  }

  private notifyUnavailableOnce(provider: string, message: string): void {
    if (this.unavailabilityNotified) return;
    this.unavailabilityNotified = true;
    this.onNotice?.({ provider, message, level: 'warning' });
  }

  getFrozenSystemPromptSnapshot(): string {
    const blocks: string[] = [];
    const agentSnap = this.store.getFrozenSnapshot('memory');
    const userSnap = this.store.getFrozenSnapshot('user');
    if (agentSnap) blocks.push(agentSnap);
    if (userSnap) blocks.push(userSnap);

    if (this.externalProvider && this.externalHealthy && this.externalProvider.systemPromptBlock) {
      const extBlock = this.externalProvider.systemPromptBlock();
      if (extBlock) blocks.push(extBlock);
    }

    return blocks.join('\n\n');
  }

  async prefetchAndBuildContext(query: string, sessionId: string): Promise<string> {
    if (!this.externalProvider || !this.externalHealthy || !this.externalProvider.prefetch) {
      return '';
    }
    if (isTrivialPrompt(query)) {
      return '';
    }
    if (!this.canAdmitExternalCall()) {
      return '';
    }

    const scrubbedQuery = redactTextForEgress(query);
    const start = Date.now();
    this.gate.inFlight++;
    const timeoutMs = this.prefetchTimeoutMs;
    let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
    const providerPromise = this.externalProvider.prefetch(scrubbedQuery, sessionId);
    // Only release the in-flight slot when the provider call actually settles.
    const trackedProvider = providerPromise.finally(() => {
      this.gate.inFlight = Math.max(0, this.gate.inFlight - 1);
    });
    try {
      const recalled = await Promise.race([
        trackedProvider,
        new Promise<null>((resolveTimeout) => {
          timeoutHandle = setTimeout(() => resolveTimeout(null), timeoutMs);
        }),
      ]);
      const elapsed = Date.now() - start;
      const timedOut = recalled === null && elapsed >= timeoutMs;
      if (timedOut || elapsed > STUCK_CALL_DEADLINE_MS) {
        this.gate.overdueStuck++;
        if (this.gate.overdueStuck >= MAX_STUCK_CALLS) {
          this.gate.circuitClosedUntil = Date.now() + PROBE_INTERVAL_MS;
        }
      } else {
        this.gate.lastSuccessAt = Date.now();
        this.gate.overdueStuck = 0;
      }
      const safeRecalled = recalled ? fenceRecalledContext(recalled) : null;
      this.lastPrefetchResult = safeRecalled;
      return safeRecalled ? buildMemoryContextBlock([safeRecalled]) : '';
    } catch (err) {
      this.gate.overdueStuck++;
      if (this.gate.overdueStuck >= MAX_STUCK_CALLS) {
        this.gate.circuitClosedUntil = Date.now() + PROBE_INTERVAL_MS;
      }
      this.notifyUnavailableOnce(
        this.externalProvider.name,
        `External memory recall degraded (${err instanceof Error ? err.message : String(err)}); built-in memory still active.`,
      );
      return '';
    } finally {
      if (timeoutHandle) clearTimeout(timeoutHandle);
    }
  }

  queuePrefetch(query: string, sessionId: string): void {
    if (!this.externalProvider || !this.externalHealthy || isTrivialPrompt(query)) {
      return;
    }
    this.pendingPrefetch = this.prefetchAndBuildContext(query, sessionId);
  }

  async consumeQueuedPrefetch(): Promise<string> {
    if (this.pendingPrefetch) {
      const pending = this.pendingPrefetch;
      this.pendingPrefetch = null;
      const res = await pending.catch(() => '');
      this.lastPrefetchResult = null;
      return res ?? '';
    }
    const last = this.lastPrefetchResult;
    this.lastPrefetchResult = null;
    return last ? buildMemoryContextBlock([fenceRecalledContext(last)]) : '';
  }

  getRecallStatus(): RecallStatus | null {
    if (!this.externalProvider || !this.externalHealthy || !this.externalProvider.recallStatus) {
      return null;
    }
    return this.externalProvider.recallStatus();
  }

  private canAdmitExternalCall(): boolean {
    if (this.gate.inFlight >= MAX_INFLIGHT_CALLS) return false;
    const now = Date.now();
    if (now < this.gate.circuitClosedUntil) {
      if (now - this.gate.lastProbeAt < PROBE_INTERVAL_MS) return false;
      this.gate.lastProbeAt = now;
    }
    return true;
  }

  async mutateStore(params: {
    target: MemoryTarget;
    operations: Array<{ action: MemoryAction; content?: string; old_text?: string }>;
    author?: string;
    origin?: string;
    writeApproval?: boolean;
  }): Promise<MemoryToolResponse> {
    if (!this.initialized) {
      this.store.loadFromDisk();
      this.initialized = true;
    }

    const useApproval = Boolean(params.writeApproval);
    if (useApproval) {
      const summary = `Apply ${params.operations.length} op(s) to ${params.target}`;
      const detail = params.operations
        .map(
          (op) => `- ${op.action}: ${op.old_text ? `${op.old_text} -> ` : ''}${op.content ?? ''}`,
        )
        .join('\n');

      const staged = await this.approvalStore.stage(this.store, {
        ownerId: this.ownerId,
        profileId: this.profileId,
        target: params.target,
        summary,
        detail,
        author: params.author ?? 'assistant',
        origin: params.origin ?? 'api',
        payload: {
          target: params.target,
          operations: params.operations,
        },
      });
      if (!staged.staged) {
        return staged.error;
      }
      return {
        success: true,
        staged: true,
        pending_id: staged.record.id,
        target: params.target,
        message: 'Memory write staged for approval.',
      };
    }

    const result = await this.store.applyBatch({
      target: params.target,
      operations: params.operations,
    });

    if (
      result.success &&
      this.externalProvider &&
      this.externalHealthy &&
      this.externalProvider.onMemoryWrite
    ) {
      for (const op of params.operations) {
        const scrubbed = redactValuesForProvider({
          target: params.target,
          action: op.action,
          content: op.content,
          oldText: op.old_text,
        });
        this.trackBackgroundSync(
          this.externalProvider.onMemoryWrite(scrubbed).catch(() => undefined),
        );
      }
    }

    return result;
  }

  listPendingApprovals(): PendingMemoryWriteRecord[] {
    return this.approvalStore.listPending();
  }

  async approvePendingWrite(pendingId: string): Promise<MemoryToolResponse> {
    return this.approvalStore.approve(pendingId, this.store);
  }

  rejectPendingWrite(pendingId: string): { rejected: boolean; error?: string } {
    return this.approvalStore.reject(pendingId);
  }

  getExternalToolSchemas(): ExternalMemoryToolSchema[] {
    if (!this.externalProvider || !this.externalHealthy || !this.externalProvider.getToolSchemas) {
      return [];
    }
    return this.externalProvider.getToolSchemas();
  }

  async handleExternalToolCall(
    name: string,
    args: Record<string, unknown>,
    sessionId: string,
  ): Promise<string> {
    if (!this.externalProvider || !this.externalHealthy || !this.externalProvider.handleToolCall) {
      return JSON.stringify({
        success: false,
        error: 'External memory provider is unavailable.',
      });
    }
    const safeArgs = redactValuesForProvider(args);
    return this.externalProvider.handleToolCall(name, safeArgs, {
      ownerId: this.ownerId,
      profileId: this.profileId,
      sessionId,
    });
  }

  syncTurn(params: {
    userMessage: string;
    assistantMessage: string;
    sessionId: string;
    transcript?: Array<{ role: string; content: string }>;
  }): void {
    this.store.resetTurnFailureCount();
    if (!this.externalProvider || !this.externalHealthy || !this.externalProvider.syncTurn) {
      return;
    }
    if (!this.canAdmitExternalCall()) return;

    const scrubbed = redactValuesForProvider(params);
    this.trackBackgroundSync(
      this.externalProvider.syncTurn(scrubbed).catch((err) => {
        this.notifyUnavailableOnce(
          this.externalProvider!.name,
          `External memory turn sync failed (${err instanceof Error ? err.message : String(err)}).`,
        );
      }),
    );
  }

  async onSessionEnd(transcript: Array<{ role: string; content: string }>): Promise<void> {
    if (this.externalProvider && this.externalHealthy && this.externalProvider.onSessionEnd) {
      const scrubbed = redactValuesForProvider(transcript);
      await this.externalProvider.onSessionEnd(scrubbed).catch(() => undefined);
    }
  }

  async onPreCompress(transcript: Array<{ role: string; content: string }>): Promise<void> {
    if (this.externalProvider && this.externalHealthy && this.externalProvider.onPreCompress) {
      const scrubbed = redactValuesForProvider(transcript);
      await this.externalProvider.onPreCompress(scrubbed).catch(() => undefined);
    }
  }

  private trackBackgroundSync(promise: Promise<void>): void {
    this.pendingBackgroundSyncs.add(promise);
    void promise.finally(() => {
      this.pendingBackgroundSyncs.delete(promise);
    });
  }

  async shutdown(): Promise<void> {
    if (this.pendingBackgroundSyncs.size > 0) {
      await Promise.race([
        Promise.allSettled(Array.from(this.pendingBackgroundSyncs)),
        new Promise<void>((r) => setTimeout(r, this.drainTimeoutMs)),
      ]);
    }
    if (this.externalProvider) {
      await Promise.race([
        this.externalProvider.shutdown().catch(() => undefined),
        new Promise<void>((r) => setTimeout(r, this.drainTimeoutMs)),
      ]);
    }
  }
}
