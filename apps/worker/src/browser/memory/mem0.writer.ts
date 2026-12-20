import type { Mem0RuntimeConfig } from './mem0.config.js';
import { computeInitialConfidence } from './mem0.confidence.js';
import { buildMem0AgentScope, MEM0_APP_NAMESPACE } from './mem0.filters.js';
import { isSafeCssSelectorSyntax, redactAndSanitizeMemoryText } from './mem0.normalizer.js';
import type { Mem0TelemetryController } from './mem0.telemetry.js';
import type {
  MemoryCandidateInput,
  MemoryLifecycleState,
  RawMem0Client,
  ScrapingOutcomeRecord,
} from './mem0.types.js';

export class Mem0WriterService {
  constructor(
    private readonly client: RawMem0Client,
    private readonly runtime: Mem0RuntimeConfig,
    private readonly telemetry: Mem0TelemetryController,
  ) {}

  async writeMemoryCandidate(
    input: MemoryCandidateInput,
    options?: { infer?: boolean },
  ): Promise<{ memoryId: string | null; status: MemoryLifecycleState }> {
    const safeTitle = redactAndSanitizeMemoryText(input.title, 160);
    const safeDesc = redactAndSanitizeMemoryText(input.description, 600);
    const safeEvidence = input.evidence
      .slice(0, 5)
      .map((e) => redactAndSanitizeMemoryText(e, 240))
      .filter(Boolean);

    if (input.selector && !isSafeCssSelectorSyntax(input.selector)) {
      throw new Error(
        `Unsafe CSS selector rejected before Mem0 write: ${input.selector.slice(0, 60)}`,
      );
    }

    // Never allow unverified LLM observations to be directly persisted as ACTIVE production memory
    const requestedState: MemoryLifecycleState = input.initialStatus ?? 'CANDIDATE';
    const initialState: MemoryLifecycleState =
      this.runtime.requireVerification &&
      (requestedState === 'ACTIVE' || requestedState === 'VERIFIED') &&
      safeEvidence.length === 0
        ? 'CANDIDATE'
        : requestedState;

    const confidence =
      typeof input.confidence === 'number'
        ? Math.max(0, Math.min(1, input.confidence))
        : computeInitialConfidence(initialState);

    const agentId = buildMem0AgentScope(input.marketplace, input.pageType);
    const metadata: Record<string, unknown> = {
      app: MEM0_APP_NAMESPACE,
      marketplace: input.marketplace,
      pageType: input.pageType,
      memoryType: input.memoryType,
      ...(input.fieldName ? { fieldName: input.fieldName } : {}),
      ...(input.selector ? { selector: input.selector } : {}),
      ...(input.strategyName ? { strategyName: input.strategyName } : {}),
      title: safeTitle,
      evidence: safeEvidence,
      sourceRunId: input.sourceRunId,
      confidence,
      verificationStatus: initialState,
      successCount: initialState === 'VERIFIED' || initialState === 'ACTIVE' ? 1 : 0,
      failureCount: input.memoryType === 'failure' ? 1 : 0,
      ...(input.extractionVersion ? { extractionVersion: input.extractionVersion } : {}),
    };

    const content = [
      `[${input.marketplace.toUpperCase()}][${input.pageType}][${input.memoryType}] ${safeTitle}`,
      safeDesc,
      input.fieldName ? `Field: ${input.fieldName}` : null,
      input.selector ? `Selector: ${input.selector}` : null,
      input.strategyName ? `Strategy: ${input.strategyName}` : null,
    ]
      .filter(Boolean)
      .join(' | ');

    const res = await this.telemetry.executeWithResilience({
      operation: 'add',
      timeoutMs: this.runtime.writeTimeoutMs,
      run: () =>
        this.client.add(content, {
          agentId,
          metadata,
          infer: options?.infer ?? false,
        }),
    });

    const firstId = res.results?.[0]?.id ?? null;
    return { memoryId: firstId, status: initialState };
  }

  async updateMemoryMetadata(
    memoryId: string,
    patch: { text?: string; metadata: Record<string, unknown> },
  ): Promise<void> {
    await this.telemetry.executeWithResilience({
      operation: 'update',
      timeoutMs: this.runtime.writeTimeoutMs,
      run: () =>
        this.client.update(memoryId, {
          ...(patch.text ? { text: redactAndSanitizeMemoryText(patch.text, 600) } : {}),
          metadata: patch.metadata,
        }),
    });
  }

  async deleteMemory(memoryId: string): Promise<void> {
    await this.telemetry.executeWithResilience({
      operation: 'delete',
      timeoutMs: this.runtime.writeTimeoutMs,
      run: () => this.client.delete(memoryId),
    });
  }

  async recordVerifiedOutcome(outcome: ScrapingOutcomeRecord): Promise<string[]> {
    const writtenIds: string[] = [];

    if (outcome.validated > 0 && outcome.verifiedSelectorsUsed?.length) {
      for (const sel of outcome.verifiedSelectorsUsed.slice(0, 4)) {
        const res = await this.writeMemoryCandidate({
          marketplace: outcome.marketplace,
          pageType: String(outcome.pageType),
          memoryType: 'selector',
          fieldName: sel.fieldName,
          selector: sel.selector,
          strategyName: outcome.strategy,
          title: `Verified ${outcome.marketplace} ${sel.fieldName} selector (${sel.matchedCount} matched)`,
          description: `Validated ${sel.matchedCount} reviews using ${outcome.strategy} on ${outcome.pageType}.`,
          evidence: outcome.evidence ?? [
            `run:${outcome.scrapingJobId}`,
            `validated:${outcome.validated}`,
          ],
          sourceRunId: outcome.scrapingJobId,
          initialStatus: 'CANDIDATE',
          extractionVersion: outcome.extractionVersion,
        });
        if (res.memoryId) writtenIds.push(res.memoryId);
      }
    }

    if (outcome.failureCategory && outcome.failureReason) {
      const failRes = await this.writeMemoryCandidate({
        marketplace: outcome.marketplace,
        pageType: String(outcome.pageType),
        memoryType: 'failure',
        strategyName: outcome.strategy,
        title: `${outcome.marketplace} extraction failure: ${outcome.failureCategory}`,
        description: outcome.failureReason,
        evidence: outcome.evidence ?? [`run:${outcome.scrapingJobId}`],
        sourceRunId: outcome.scrapingJobId,
        initialStatus: 'VERIFIED',
        confidence: 0.75,
        extractionVersion: outcome.extractionVersion,
      });
      if (failRes.memoryId) writtenIds.push(failRes.memoryId);
    }

    return writtenIds;
  }
}
