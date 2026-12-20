import { createHash } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database, Json, ScrapingMemoryCandidateRow } from '@producttruth/database-types';
import { getMetricsRegistry, type ObservabilityMetricsRegistry } from '@producttruth/logger';
import type { Mem0RuntimeConfig } from './mem0.config.js';
import { adjustConfidenceOnOutcome, computeInitialConfidence } from './mem0.confidence.js';
import { isSafeCssSelectorSyntax, redactAndSanitizeMemoryText } from './mem0.normalizer.js';
import type { Mem0WriterService } from './mem0.writer.js';
import type { MemoryCandidateInput, MemoryLifecycleState } from './mem0.types.js';

export interface CandidateVerificationChecks {
  selectorSyntaxValid: boolean;
  pageExistenceVerified: boolean;
  marketplaceMatched: boolean;
  productIdentityVerified: boolean;
  fieldExtractionVerified: boolean;
  evidenceVerified: boolean;
  testsPassed?: boolean;
}

export interface MemoryCandidateRecord {
  id: string;
  fingerprint: string;
  marketplace: 'amazon' | 'flipkart';
  pageType: string;
  memoryType: MemoryCandidateInput['memoryType'];
  fieldName: string | null;
  selector: string | null;
  strategyName: string | null;
  title: string;
  description: string;
  evidence: string[];
  sourceRunId: string;
  confidence: number;
  verificationStatus: MemoryLifecycleState;
  successCount: number;
  failureCount: number;
  mem0MemoryId: string | null;
  rejectedReason: string | null;
  lastVerifiedAt: string | null;
  promotedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export function computeMemoryFingerprint(input: {
  marketplace: string;
  pageType: string;
  memoryType: string;
  fieldName?: string;
  selector?: string;
  strategyName?: string;
}): string {
  const canonical = [
    input.marketplace.toLowerCase(),
    input.pageType.toUpperCase(),
    input.memoryType.toLowerCase(),
    input.fieldName?.toLowerCase() ?? '',
    input.selector?.trim() ?? '',
    input.strategyName?.toLowerCase() ?? '',
  ].join('|');
  return createHash('sha256').update(canonical, 'utf8').digest('hex').slice(0, 32);
}

export class MemoryPromotionService {
  private readonly localCandidates = new Map<string, MemoryCandidateRecord>();

  constructor(
    private readonly runtime: Mem0RuntimeConfig,
    private readonly writer: Mem0WriterService | null,
    private readonly supabase?: SupabaseClient<Database> | null,
    private readonly metrics?: ObservabilityMetricsRegistry,
  ) {}

  private get registry(): ObservabilityMetricsRegistry {
    return this.metrics ?? getMetricsRegistry('worker');
  }

  private async logEvent(params: {
    candidateId?: string | null;
    mem0MemoryId?: string | null;
    marketplace: string;
    pageType?: string;
    eventType: 'CANDIDATE_CREATED' | 'VERIFIED' | 'PROMOTED' | 'REJECTED' | 'FAILURE';
    sourceRunId?: string;
    success: boolean;
    details?: Record<string, unknown>;
  }): Promise<void> {
    if (!this.supabase) return;
    try {
      await this.supabase.from('scraping_memory_events').insert({
        id: crypto.randomUUID(),
        candidate_id: params.candidateId ?? null,
        mem0_memory_id: params.mem0MemoryId ?? null,
        marketplace: params.marketplace,
        page_type: params.pageType ?? null,
        event_type: params.eventType,
        source_run_id: params.sourceRunId ?? null,
        latency_ms: 0,
        success: params.success,
        details_json: (params.details ?? {}) as Json,
        created_at: new Date().toISOString(),
      });
    } catch {
      // Governance audit failures must not abort scraping
    }
  }

  async registerCandidate(input: MemoryCandidateInput): Promise<MemoryCandidateRecord> {
    if (input.selector && !isSafeCssSelectorSyntax(input.selector)) {
      throw new Error(`Invalid CSS selector rejected from candidate registration.`);
    }

    const fingerprint = computeMemoryFingerprint(input);
    const now = new Date().toISOString();
    const safeEvidence = input.evidence
      .map((e) => redactAndSanitizeMemoryText(e, 240))
      .filter(Boolean);
    const initialStatus: MemoryLifecycleState = 'CANDIDATE';
    const initialConfidence =
      typeof input.confidence === 'number'
        ? Math.min(0.6, Math.max(0.1, input.confidence))
        : computeInitialConfidence(initialStatus);

    const existing = this.localCandidates.get(fingerprint);
    if (existing) {
      existing.updatedAt = now;
      existing.evidence = Array.from(new Set([...existing.evidence, ...safeEvidence])).slice(0, 8);
      return existing;
    }

    const record: MemoryCandidateRecord = {
      id: crypto.randomUUID(),
      fingerprint,
      marketplace: input.marketplace,
      pageType: input.pageType,
      memoryType: input.memoryType,
      fieldName: input.fieldName ?? null,
      selector: input.selector ?? null,
      strategyName: input.strategyName ?? null,
      title: redactAndSanitizeMemoryText(input.title, 160),
      description: redactAndSanitizeMemoryText(input.description, 600),
      evidence: safeEvidence,
      sourceRunId: input.sourceRunId,
      confidence: initialConfidence,
      verificationStatus: initialStatus,
      successCount: 0,
      failureCount: 0,
      mem0MemoryId: null,
      rejectedReason: null,
      lastVerifiedAt: null,
      promotedAt: null,
      createdAt: now,
      updatedAt: now,
    };

    if (this.supabase) {
      try {
        const { data: dbExisting } = await this.supabase
          .from('scraping_memory_candidates')
          .select('*')
          .eq('fingerprint', fingerprint)
          .maybeSingle();

        if (dbExisting) {
          const row = dbExisting as ScrapingMemoryCandidateRow;
          record.id = row.id;
          record.verificationStatus = row.verification_status;
          record.confidence = row.confidence;
          record.successCount = row.success_count;
          record.failureCount = row.failure_count;
          record.mem0MemoryId = row.mem0_memory_id;
          this.localCandidates.set(fingerprint, record);
          return record;
        }

        await this.supabase.from('scraping_memory_candidates').insert({
          id: record.id,
          marketplace: record.marketplace,
          page_type: record.pageType,
          memory_type: record.memoryType,
          field_name: record.fieldName,
          selector: record.selector,
          strategy_name: record.strategyName,
          title: record.title,
          description: record.description,
          evidence_json: record.evidence as unknown as Json,
          source_run_id: record.sourceRunId,
          confidence: record.confidence,
          verification_status: record.verificationStatus,
          success_count: 0,
          failure_count: 0,
          mem0_memory_id: null,
          fingerprint,
          created_at: now,
          updated_at: now,
        });
      } catch {
        // Continue cleanly in memory if Supabase table unavailable
      }
    }

    this.localCandidates.set(fingerprint, record);
    this.registry.recordMem0Candidate();
    await this.logEvent({
      candidateId: record.id,
      marketplace: record.marketplace,
      pageType: record.pageType,
      eventType: 'CANDIDATE_CREATED',
      sourceRunId: record.sourceRunId,
      success: true,
      details: { title: record.title, fieldName: record.fieldName },
    });

    return record;
  }

  /**
   * Evaluates verification gates and promotes through:
   * CANDIDATE -> TESTED -> VERIFIED -> ACTIVE (only when repeated-success thresholds hold).
   */
  async verifyAndPromote(
    fingerprint: string,
    checks: CandidateVerificationChecks,
    sourceRunId: string,
  ): Promise<MemoryCandidateRecord | null> {
    const candidate = this.localCandidates.get(fingerprint);
    if (!candidate || candidate.verificationStatus === 'REJECTED') {
      return candidate ?? null;
    }

    const allCorePassed =
      checks.selectorSyntaxValid &&
      checks.pageExistenceVerified &&
      checks.marketplaceMatched &&
      checks.productIdentityVerified &&
      checks.fieldExtractionVerified &&
      checks.evidenceVerified;

    const now = new Date().toISOString();
    if (!allCorePassed) {
      candidate.failureCount++;
      candidate.confidence = adjustConfidenceOnOutcome(candidate.confidence, false);
      candidate.updatedAt = now;
      if (candidate.failureCount >= 2 || !checks.selectorSyntaxValid) {
        candidate.verificationStatus = 'REJECTED';
        candidate.rejectedReason = 'Failed selector/evidence verification gates.';
        this.registry.recordMem0Rejection();
      }
      await this.syncCandidateToDb(candidate);
      return candidate;
    }

    candidate.successCount++;
    candidate.confidence = adjustConfidenceOnOutcome(candidate.confidence, true);
    candidate.lastVerifiedAt = now;
    candidate.updatedAt = now;

    if (checks.testsPassed && candidate.verificationStatus === 'CANDIDATE') {
      candidate.verificationStatus = 'TESTED';
    } else if (candidate.verificationStatus === 'CANDIDATE') {
      candidate.verificationStatus = 'TESTED';
    }

    const meetsRepeatedSuccess = candidate.successCount >= this.runtime.minSuccessCount;
    const meetsConfidence = candidate.confidence >= this.runtime.minPromotionConfidence;

    if (meetsRepeatedSuccess && meetsConfidence) {
      const targetState: MemoryLifecycleState = this.runtime.promotionEnabled
        ? 'ACTIVE'
        : 'VERIFIED';
      const previouslyPromoted =
        candidate.verificationStatus === 'VERIFIED' || candidate.verificationStatus === 'ACTIVE';
      candidate.verificationStatus = targetState;
      if (!candidate.promotedAt) {
        candidate.promotedAt = now;
      }

      if (this.writer) {
        try {
          if (candidate.mem0MemoryId) {
            await this.writer.updateMemoryMetadata(candidate.mem0MemoryId, {
              metadata: {
                verificationStatus: candidate.verificationStatus,
                confidence: candidate.confidence,
                successCount: candidate.successCount,
                failureCount: candidate.failureCount,
                lastVerifiedAt: now,
              },
            });
          } else {
            const added = await this.writer.writeMemoryCandidate(
              {
                marketplace: candidate.marketplace,
                pageType: candidate.pageType,
                memoryType: candidate.memoryType,
                fieldName: candidate.fieldName ?? undefined,
                selector: candidate.selector ?? undefined,
                strategyName: candidate.strategyName ?? undefined,
                title: candidate.title,
                description: candidate.description,
                evidence: candidate.evidence,
                sourceRunId,
                initialStatus: candidate.verificationStatus,
                confidence: candidate.confidence,
              },
              { infer: false },
            );
            candidate.mem0MemoryId = added.memoryId;
          }
        } catch {
          // Mem0 write failure should never crash verification
        }
      }

      if (!previouslyPromoted) {
        this.registry.recordMem0Promotion();
        await this.logEvent({
          candidateId: candidate.id,
          mem0MemoryId: candidate.mem0MemoryId,
          marketplace: candidate.marketplace,
          pageType: candidate.pageType,
          eventType: 'PROMOTED',
          sourceRunId,
          success: true,
          details: {
            newStatus: candidate.verificationStatus,
            confidence: candidate.confidence,
            successCount: candidate.successCount,
          },
        });
      }
    } else {
      await this.logEvent({
        candidateId: candidate.id,
        marketplace: candidate.marketplace,
        pageType: candidate.pageType,
        eventType: 'VERIFIED',
        sourceRunId,
        success: true,
        details: {
          status: candidate.verificationStatus,
          confidence: candidate.confidence,
          successCount: candidate.successCount,
        },
      });
    }

    await this.syncCandidateToDb(candidate);
    return candidate;
  }

  async rejectCandidate(
    fingerprint: string,
    reason: string,
  ): Promise<MemoryCandidateRecord | null> {
    const candidate = this.localCandidates.get(fingerprint);
    if (!candidate) return null;

    candidate.verificationStatus = 'REJECTED';
    candidate.confidence = 0;
    candidate.failureCount++;
    candidate.rejectedReason = redactAndSanitizeMemoryText(reason, 240);
    candidate.updatedAt = new Date().toISOString();

    if (this.writer && candidate.mem0MemoryId) {
      await this.writer
        .updateMemoryMetadata(candidate.mem0MemoryId, {
          metadata: {
            verificationStatus: 'REJECTED',
            confidence: 0,
            failureCount: candidate.failureCount,
          },
        })
        .catch(() => undefined);
    }

    this.registry.recordMem0Rejection();
    await this.syncCandidateToDb(candidate);
    await this.logEvent({
      candidateId: candidate.id,
      mem0MemoryId: candidate.mem0MemoryId,
      marketplace: candidate.marketplace,
      pageType: candidate.pageType,
      eventType: 'REJECTED',
      success: true,
      details: { reason: candidate.rejectedReason },
    });

    return candidate;
  }

  getCandidateByFingerprint(fingerprint: string): MemoryCandidateRecord | undefined {
    return this.localCandidates.get(fingerprint);
  }

  listCandidates(filter?: {
    marketplace?: 'amazon' | 'flipkart';
    status?: MemoryLifecycleState;
  }): MemoryCandidateRecord[] {
    return Array.from(this.localCandidates.values()).filter((c) => {
      if (filter?.marketplace && c.marketplace !== filter.marketplace) return false;
      if (filter?.status && c.verificationStatus !== filter.status) return false;
      return true;
    });
  }

  private async syncCandidateToDb(candidate: MemoryCandidateRecord): Promise<void> {
    if (!this.supabase) return;
    try {
      await this.supabase
        .from('scraping_memory_candidates')
        .update({
          confidence: candidate.confidence,
          verification_status: candidate.verificationStatus,
          success_count: candidate.successCount,
          failure_count: candidate.failureCount,
          mem0_memory_id: candidate.mem0MemoryId,
          rejected_reason: candidate.rejectedReason,
          last_verified_at: candidate.lastVerifiedAt,
          promoted_at: candidate.promotedAt,
          updated_at: candidate.updatedAt,
        })
        .eq('id', candidate.id);
    } catch {
      // ignore governance sync error on offline runs
    }
  }
}
