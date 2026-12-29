import { WorkflowTools } from './tool-registry';
import { z } from 'zod';
import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import type { DataStoreService } from '../common/data-store.service';
import type { AuthUserContext } from '../common/data-store.types';
import type { AgentRuntimeService } from './agent-runtime.service';
import { EvidenceService } from '../evidence/evidence.service';
import { plan, sample, report, validateRecords } from '../evidence/research';
import { MAX_EVIDENCE_REVIEWS, type EvidenceCoverage } from '../evidence/evidence.types';
import type { RunAgentTurnParams } from './agent.types';
import { journal } from './journal';
import { AgentEventEmitter, agentRunHub } from './agent-events';
import type { AgentStreamEvent } from './agent.types';
import type { Marketplace } from '@producttruth/shared-contracts';
import type { AIProvider } from '@producttruth/ai-contracts';
const hasControlCharacters = (value: string) =>
  Array.from(value).some((character) => character.charCodeAt(0) <= 0x1f);
const hasInvalidTextControls = (value: string) =>
  Array.from(value).some((character) => {
    const code = character.charCodeAt(0);
    return code <= 0x08 || (code >= 0x0e && code <= 0x1f);
  });
export const documentSchema = z
  .object({
    name: z
      .string()
      .regex(/^[^/\\]{1,120}\.(txt|csv|json|md)$/i)
      .refine((name) => !hasControlCharacters(name)),
    text: z
      .string()
      .min(1)
      .max(40000)
      .refine((s) => !!s.trim() && !hasInvalidTextControls(s) && Buffer.byteLength(s) <= 40000),
  })
  .refine((f) => {
    try {
      if (/\.json$/i.test(f.name)) JSON.parse(f.text);
      return true;
    } catch {
      return false;
    }
  });
export const safeNote = z
  .string()
  .trim()
  .min(1)
  .max(350)
  .refine(
    (s) =>
      !/(pass(word|code)|secret|api.?key|token|credit.card|private.key|\d{8}|@|https?:|\n)/i.test(
        s,
      ),
  );
type Input = {
  question: string;
  conversationId?: string;
  sourceIds?: Marketplace[];
  productIds?: string[];
  idempotencyKey?: string;
  file?: z.infer<typeof documentSchema>;
};
export async function catalog(store: DataStoreService, user: string) {
  const items = await store.repositories.products.listProducts(user);
  if (!items.length) return [];
  const { jobs } = await store.repositories.dataLab.listUserHistory(user);
  const allowed = new Set(jobs.map((j) => j.product_listing_id));
  return items.filter(
    (i) => !i.listings.length || i.listings.some((l) => allowed.has(l.id)) || i.isSaved,
  );
}
export async function supportingRecords(
  store: DataStoreService,
  user: string,
  productIds: string[],
) {
  const items = await catalog(store, user);
  if (productIds.some((id) => !items.some((p) => p.id === id)))
    throw new NotFoundException('Product unavailable.');
  const engine = new EvidenceService(store);
  const p = plan('review summary', '');
  return Promise.all(
    productIds.map(async (productId) => {
      const { candidateReviews } = await engine.retrieve({
        question: '',
        broad: true,
        productIds: [productId],
        limit: MAX_EVIDENCE_REVIEWS,
      });
      return { productId, records: validateRecords(candidateReviews, p) };
    }),
  );
}
export type Progress =
  AgentStreamEvent | { type: 'progress'; label: string; conversationId: string; runId: string };
export function isCapabilityQuestion(question: string): boolean {
  const q = question.trim();
  if (!q) return false;
  const patterns = [
    /\bhow many\s+(?:product\s+)?reviews?\b.*\b(?:can|could|do|does|are|is|you|one time|at once|limit|cap|maximum|max)\b/i,
    /\bwhat(?:'s| is| are)\s+(?:your|the|empiric'?s?)?\s*(?:review|scraping|collection)?\s*(?:limit|cap|maximum|max|capacity|capabilities|features)\b/i,
    /\b(?:what can you do|what do you do|what are your capabilities|what (?:products?|sources?|marketplaces?|channels?|platforms?) can you)\b/i,
    /\b(?:which|what)\s+(?:channels?|platforms?|sites?)\s+(?:can you|do you)\s+(?:search|read|support)\b/i,
    /\b(?:how do you work|how does (?:empiric|this|the agent) work|who are you|what is empiric|tell me about (?:your|empiric))\b/i,
    /\b(?:can you|do you)\s+(?:browse|search|scrape|collect|analy[sz]e|compare|fetch)\b/i,
    /\b(?:is there|do you have)\s+(?:a|any)?\s*(?:review\s+)?(?:limit|cap|maximum)\b/i,
    /\b(?:review|scraping)\s+(?:limit|cap|maximum)\b/i,
  ];
  return patterns.some((pattern) => pattern.test(q));
}

export const active = new Map<string, { user: string; abort: AbortController; chat: string }>();
export async function executeResearch(
  store: DataStoreService,
  runtime: AgentRuntimeService,
  evidence: EvidenceService,
  provider: () => AIProvider,
  user: AuthUserContext,
  body: Input,
  send?: (event: Progress) => void,
) {
  const uid = user.userId,
    repo = store.repositories.assistant,
    q = body.question;
  if (/(?:password|secret|api.?key|access.?token)\s*(?:is|:|=)\s*\S+/i.test(q))
    throw new BadRequestException('Remove secrets before sending.');
  let chat = body.conversationId ? await repo.getConversationById(body.conversationId) : null;
  if (body.conversationId && !chat) throw new NotFoundException();
  if (chat && chat.user_id !== uid) throw new ForbiddenException();
  const history = chat ? await repo.listMessages(chat.id) : [];
  const match =
    body.idempotencyKey &&
    history.find((m) => (m.model_metadata as { key?: string } | null)?.key === body.idempotencyKey);
  if (match) {
    const replay = {
      idempotentReplay: true,
      runId: String((match.model_metadata as { runId: string }).runId),
      conversationId: chat!.id,
      message: match,
      verifiedCitations: match.citations as unknown as import('./agent.types').VerifiedCitation[],
      insufficientEvidence: match.insufficient_evidence,
      memoryNotice: null,
      toolEvents: [],
    };
    const replayEmitter = new AgentEventEmitter({
      runId: replay.runId,
      conversationId: chat!.id,
      sink: send ? (event) => send(event as Progress) : undefined,
    });
    replayEmitter.forward({
      type: 'assistant_completed',
      ...replay,
    } as unknown as AgentStreamEvent);
    return replay;
  }
  const last = history.filter((m) => m.role === 'assistant').at(-1)?.model_metadata as
    { context?: string; productIds?: string[] } | undefined;
  const p = plan(q, last?.context ?? '', body.sourceIds);
  const capabilityQuery = isCapabilityQuestion(q);
  const memory = q.match(/^(?:please )?(?:remember(?: that)?|save to memory:?|i prefer)\s+(.+)/i);
  const recall =
    /what (?:do you |can you )?(?:know|remember) about me|my (?:preferences|memory)|what do you remember/i.test(
      q,
    );
  const sessionQuery = q
    .match(
      /^(?:find|search) (?:my )?(?:past |previous )?(?:chat|session|conversation|message)s?(?: for| about| containing)?\s+(.+)/i,
    )?.[1]
    ?.replace(/[.?!]+$/, '');
  let direct = !!(sessionQuery || memory || recall || body.file || capabilityQuery);
  const products = direct || p.useSample ? [] : await catalog(store, uid);
  let productIds =
    direct || p.useSample
      ? []
      : body.productIds?.length
        ? body.productIds
        : p.follow
          ? (last?.productIds ?? chat?.product_ids ?? [])
          : (chat?.product_ids ?? []);
  if (productIds.some((id) => !products.some((i) => i.id === id)))
    throw new NotFoundException('Product unavailable in this workspace.');
  const urls = q.match(/https?:\/\/[^\s]+/gi) ?? [];
  const identifiers = urls.flatMap((u) => {
    try {
      const link = new URL(u);
      if (/(^|\.)amazon\.(in|com|co\.uk)$/i.test(link.hostname))
        return [link.pathname.match(/\/(?:dp|product)\/([a-z0-9]{10})/i)?.[1]?.toLowerCase()];
      if (/(^|\.)flipkart.com$/i.test(link.hostname))
        return [link.searchParams.get('pid')?.toLowerCase()];
    } catch (error) {
      if (!(error instanceof TypeError)) throw error;
    }
    return [];
  });
  const requestedModel =
    q.toLowerCase().match(/\b(?=[a-z0-9-]*\d)(?=[a-z0-9-]*[a-z])[a-z0-9-]{5,}\b/g) ?? [];
  const matched = products.filter(
    (i) =>
      i.listings.some((l) => q.toLowerCase().includes(l.external_product_id.toLowerCase())) ||
      i.name
        .toLowerCase()
        .split(/\W+/)
        .some(
          (w) =>
            w.length > 4 &&
            !['sample', 'dataset', 'wireless'].includes(w) &&
            q.toLowerCase().includes(w),
        ),
  );
  if (!direct && !body.productIds?.length && matched.length)
    productIds = matched.slice(0, 4).map((i) => i.id);
  if (
    !productIds.length &&
    (/amazon|flipkart|my products|my reviews|stored|my feedback/i.test(q) || p.topic.length)
  )
    productIds = products
      .filter((i) => i.listings.some((l) => p.sources.includes(l.marketplace)))
      .slice(0, 4)
      .map((i) => i.id);
  if (urls.length)
    productIds = products
      .filter((i) =>
        i.listings.some((l) => identifiers.includes(l.external_product_id.toLowerCase())),
      )
      .map((i) => i.id)
      .slice(0, 4);
  const unmatched = urls.length
    ? !productIds.length || identifiers.length !== urls.length
    : requestedModel.some(
        (model) =>
          !products.some(
            (i) =>
              i.name.toLowerCase().includes(model) ||
              i.listings.some((l) => l.external_product_id.toLowerCase() === model),
          ),
      );
  if (unmatched) productIds = [];
  const broad =
    /research|report|review|weak|strong|strength|compare|feedback|complaint|worth|analy|issue|problem|pros|cons\b|summary|better|recommend|buy|opinion|pattern|difference/i.test(
      q,
    );
  const unsupported = /\b(reddit|linkedin)\b/i.test(q);
  const researchIntent = !!(
    body.productIds?.length ||
    urls.length > 0 ||
    p.useSample ||
    p.comparison ||
    p.topic.length > 0 ||
    broad ||
    matched.length > 0 ||
    unmatched ||
    unsupported ||
    (p.follow && productIds.length > 0) ||
    /\b(?:amazon|flipkart|products?|reviews?|listings?|stored|catalog|feedback)\b/i.test(q)
  );
  if (!direct && !researchIntent && /[a-z0-9]/i.test(q)) {
    direct = true;
    productIds = [];
  }
  if (!chat)
    chat = await repo.createConversation({ userId: uid, productIds, title: q.slice(0, 76) });
  const cid = chat.id,
    runId = crypto.randomUUID(),
    abort = new AbortController(),
    trace: string[] = [];
  if ([...active.values()].some((r) => r.chat === cid))
    throw new BadRequestException('Conversation already running.');
  active.set(runId, { user: uid, abort, chat: cid });
  agentRunHub.register(runId, uid, cid);
  const deadline = setTimeout(() => abort.abort(), store.config.AGENT_TIMEOUT_MS);
  const timeline: { state: string; time: number }[] = [];
  let currentState = 'CONTEXT_LOADING';
  const workflowRef: { tools?: WorkflowTools } = {};
  let journalWrite: Promise<void> = Promise.resolve();
  const persistRun = (state = currentState): Promise<void> => {
    currentState = state;
    const snapshot = {
      state,
      trace: [...trace],
      chat: cid,
      time: Date.now(),
      timeline: [...timeline],
      tools: [...(workflowRef.tools?.events ?? [])],
      events: emitter.getActivityEvents(),
      lastEventId: emitter.lastEventId,
      userId: uid,
      conversationId: cid,
    };
    journalWrite = journalWrite
      .then(() => journal.write(uid, 'run', runId, snapshot))
      .catch(() => undefined);
    return journalWrite;
  };
  const emitter = new AgentEventEmitter({
    runId,
    conversationId: cid,
    sink: send ? (event) => send(event as Progress) : undefined,
    publish: (event) => agentRunHub.publish(runId, event),
    persist: () => {
      void persistRun().catch(() => undefined);
    },
  });
  const tools = new WorkflowTools(uid, runId, abort.signal, (event) =>
    emitter.forward(event as AgentStreamEvent),
  );
  workflowRef.tools = tools;
  emitter.forward({
    type: 'run_started',
    runId,
    conversationId: cid,
    ts: new Date().toISOString(),
  });
  const step = async (state: string, label?: string) => {
    if (label) trace.push(label);
    timeline.push({ state, time: Date.now() });
    await persistRun(state);
    if (label) abort.signal.throwIfAborted();
  };
  try {
    await step('CONTEXT_LOADING');
    const memoryOff =
      (await journal.read(uid, 'settings', 'memory')).disabled === true ||
      !store.config.MEMORY_ENABLED;
    const entries = memoryOff ? [] : (await runtime.getMemoryOverview(uid)).user.entries;
    await step('INTENT_DETECTION');
    await step('PLANNING');
    let localAnswer: string | undefined;
    let rows: RunAgentTurnParams['candidateReviews'] = [];
    const stats: Pick<RunAgentTurnParams, 'truthScores' | 'aspectStats'> = {
      truthScores: [],
      aspectStats: [],
    };
    let evidenceCoverage: EvidenceCoverage[] = [];
    if (sessionQuery) {
      await step('TOOL_EXECUTION', 'Searching your previous conversations');
      const matches = await tools.call('session_search', uid, { query: sessionQuery }, () =>
        runtime.searchUserConversations({ userId: uid, query: sessionQuery }),
      );
      localAnswer = matches.length
        ? '**Previous messages** — conversation history, not verified evidence.\n\n' +
          matches
            .map((m) => '    ' + (m.title + ' · ' + m.snippet).replace(/\s+/g, ' '))
            .join('\n\n')
        : 'No matching past messages found.';
    } else if (body.file) {
      const fileOperationId = `file-${runId.slice(0, 8)}`;
      const fileStartedAt = Date.now();
      emitter.startOperation(fileOperationId, 'document_analysis');
      try {
        const rawLines = body.file.text.split(/\r?\n/);
        const totalLines = rawLines.filter((line) => line.trim()).length;
        const lineLabel = `document line${totalLines === 1 ? '' : 's'}`;
        emitter.progress(fileOperationId, 'document_analysis', {
          message: `Analyzing ${totalLines} ${lineLabel}...`,
          current: 0,
          total: totalLines,
          unit: 'lines',
        });
        const lines: { i: number; text: string; score: number }[] = [];
        let processedLines = 0;
        for (let index = 0; index < rawLines.length; index += 1) {
          const text = rawLines[index]!;
          if (!text.trim()) continue;
          processedLines += 1;
          lines.push({
            i: index + 1,
            text,
            score: p.keywords.filter((w) => text.toLowerCase().includes(w)).length,
          });
          if (processedLines % 50 === 0 && processedLines < totalLines) {
            emitter.progress(fileOperationId, 'document_analysis', {
              message: `Analyzing ${totalLines} ${lineLabel}...`,
              current: processedLines,
              total: totalLines,
              unit: 'lines',
            });
            await new Promise((resolve) => setImmediate(resolve));
          }
        }
        await step('TOOL_EXECUTION', `Searching ${lines.length} nonempty lines`);
        const relevant = lines
          .filter((l) => l.score || /summar|overview|report|analyse|analyze/i.test(q))
          .sort((a, b) => b.score - a.score)
          .slice(0, 8);
        localAnswer =
          `**User document** · ${body.file.name.replace(/[^\w .-]/g, '')} · ${lines.length} nonempty lines. Not independently verified.\n\n` +
          (relevant.length
            ? relevant.map((l) => `Line ${l.i}\n\n    ${l.text.slice(0, 420)}`).join('\n\n')
            : 'No matching passages found.');
        emitter.finishOperation(
          fileOperationId,
          'document_analysis',
          true,
          Date.now() - fileStartedAt,
        );
      } catch (error) {
        emitter.finishOperation(
          fileOperationId,
          'document_analysis',
          false,
          Date.now() - fileStartedAt,
        );
        throw error;
      }
    } else if (memory || recall) {
      if (memoryOff) localAnswer = 'Memory is off. Enable it in Memory to save preferences.';
      else if (memory) {
        const note = safeNote.safeParse(/^i prefer/i.test(q) ? q : memory[1]);
        if (!note.success)
          localAnswer = 'Please provide a short preference without sensitive details.';
        else if (entries.some((e) => e.toLowerCase() === note.data.toLowerCase()))
          localAnswer = 'That preference is already saved.';
        else {
          await step('TOOL_EXECUTION', 'Saving your preference');
          const result = await tools.call('memory', uid, { content: note.data }, () =>
            runtime.mutateMemory({
              userId: uid,
              args: { target: 'user', action: 'add', content: note.data },
              writeApprovalOverride: false,
            }),
          );
          localAnswer = result.success
            ? 'Saved to your personal memory. You can review or remove it in Memory.'
            : 'That preference could not be saved. Check your memory limit.';
        }
      } else
        localAnswer = entries.length
          ? '**Saved preferences**\n\n' + entries.map((e) => '    ' + e).join('\n\n')
          : 'You have no saved preferences.';
    } else if (capabilityQuery) {
      const maxReviewCapacity = Math.max(
        store.config.APIFY_MAX_REVIEWS_PER_PRODUCT,
        store.config.BROWSER_MAX_REVIEWS_PER_PRODUCT,
        store.config.STAGEHAND_MAX_REVIEWS_PER_PRODUCT,
      );
      const asksReviewCapacity =
        /how\s+many|reviews?|limit|cap|maximum|max|scrape|collect|one\s+time|at\s+once/i.test(q);
      const agentReachChannels =
        'GitHub, YouTube, Web, Reddit, LinkedIn, Twitter/X, Facebook, and Instagram';
      const agentReachNote = `I can also search public content on ${agentReachChannels} through the integrated Agent Reach tool. That tool is intentionally limited to those eight platforms only (read-only); it never uses Xiaohongshu, Bilibili, BOSS, V2EX, Xueqiu, or Xiaoyuzhou. Amazon and Flipkart product analysis remains available separately. Some platform actions may require a login, browser session, or API key, and I will report that limitation plainly instead of inventing results.`;
      localAnswer = asksReviewCapacity
        ? `**Review collection capacity**\n\nThere is **no free-tier review cap** per product or per day.\n\n- **Analyze page:** keeps a manual default of **20 reviews** for users who want a quick default; you can still choose 10, 20, 22, 50, 100, 200, 500, or 1,000 there.\n- **Trust Agent:** has **no default review limit**. When you ask me to analyze a product without specifying a count, I collect the full available set up to the configured provider capacity instead of silently stopping at 20. If you specify a count, I use that count.\n\nThe current deployment's configured technical ceiling is **${maxReviewCapacity.toLocaleString('en-US')} reviews per product** across supported providers. Actual collection may be lower depending on how many public reviews the marketplace exposes and how long collection takes.\n\n${agentReachNote}`
        : `**EMPIRIC capabilities**\n\nI can analyze Amazon and Flipkart products from review evidence, answer product questions, compare products, discover products through free web/browser search, and retain your preferences. Live collection has **no free-tier review-count cap**: the Analyze page defaults to 20 reviews, while Trust Agent has **no default limit** and uses the full configured provider capacity when no count is specified (current technical ceiling ${maxReviewCapacity.toLocaleString('en-US')} reviews per product).\n\n${agentReachNote}`;
    } else if (!direct) {
      if (!unmatched && !unsupported && p.sources.length && (p.useSample || productIds.length)) {
        const productSources = new Set(
          products
            .filter((product) => productIds.includes(product.id))
            .flatMap((product) => product.listings.map((listing) => listing.marketplace)),
        );
        const retrievalSources = p.useSample
          ? p.sources
          : productSources.size
            ? p.sources.filter((source) => productSources.has(source))
            : p.sources;
        const sourcesToQuery = retrievalSources.length ? retrievalSources : p.sources;
        await step('TOOL_SELECTION');
        await step(
          'TOOL_EXECUTION',
          `Retrieving ${p.useSample ? 'synthetic' : 'stored'} records · ${sourcesToQuery.join(' + ')}`,
        );
        const results = await Promise.allSettled(
          sourcesToQuery.map((source) =>
            tools.call(
              'evidence',
              uid,
              { source, sample: p.useSample, ids: productIds },
              async () => {
                if (p.useSample) return sample(source);
                const data = await evidence.retrieve({
                  question: q,
                  sourceIds: [source],
                  productIds,
                  broad: broad || !!p.topic.length,
                  limit: MAX_EVIDENCE_REVIEWS,
                });
                return data.candidateReviews.filter(
                  (r) => r.sourceId === source && productIds.includes(r.productId),
                );
              },
            ),
          ),
        );
        for (const result of results)
          if (result.status === 'fulfilled') rows.push(...result.value);
          else await step('RESULT_INSPECTION', 'A source failed. Coverage is partial.');
        if (p.useSample && !broad && !p.topic.length)
          rows = rows.filter((r) =>
            p.keywords.some((k) => k.length > 3 && r.snippet.toLowerCase().includes(k)),
          );
        await step(
          'RESULT_INSPECTION',
          `Checking ${rows.length} records for relevance and duplicates`,
        );
        rows = validateRecords(rows, p);
        if (!p.useSample && productIds.length) {
          const [grounding, reports] = await Promise.all([
            store.repositories.assistant.getGroundingContext(productIds),
            Promise.all(productIds.map((id) => store.repositories.products.getProductReport(id))),
          ]);
          stats.truthScores = grounding.truthScores;
          stats.aspectStats = grounding.aspectStats;
          evidenceCoverage = reports
            .filter((report): report is NonNullable<typeof report> => Boolean(report))
            .map((report) => {
              const evidenceSampleSize = rows.filter(
                (row) => row.productId === report.product.id,
              ).length;
              return {
                productId: report.product.id,
                productName: report.product.name,
                collected: report.reviewVolume.collected,
                stored: report.reviewVolume.totalStored,
                qualified: report.reviewVolume.qualified,
                rejected: report.reviewVolume.rejected,
                evidenceSampleSize,
                evidenceSelection:
                  evidenceSampleSize >= report.reviewVolume.qualified
                    ? 'all_qualified'
                    : 'substantive_qualified_sample',
              };
            });
        }
        await step('EVIDENCE_VALIDATION', `Validated ${rows.length} supporting records`);
      }
      if (rows.length && provider().providerId === 'mock')
        localAnswer = report(
          rows,
          p,
          entries.some((e) => /brief|short|concise/i.test(e)),
        );
    }
    await step('RESPONSE_GENERATION');
    const result = await runtime.runAgentTurn({
      userId: uid,
      userRole: user.role,
      conversation: chat,
      question: q,
      productIds,
      sourceIds: p.sources,
      sourceSelection: body.sourceIds?.length ? 'selected' : 'automatic',
      ...stats,
      evidenceCoverage,
      candidateReviews: rows,
      aiProvider: provider(),
      localAnswer,
      direct,
      memoryOff,
      workflowEvents: tools.events,
      trace,
      context: direct
        ? last?.context
        : p.useSample
          ? `sample ${p.sources.join(' ')}`
          : `stored ${p.sources.join(' ')}`,
      requestId: runId,
      idempotencyKey: body.idempotencyKey,
      signal: abort.signal,
      onEvent: send ? (event) => send(event as Progress) : undefined,
      agentEvents: emitter,
    });
    await step('COMPLETED');
    return result;
  } catch (err) {
    if (abort.signal.aborted && !emitter.isTerminal()) {
      emitter.forward({ type: 'run_cancelled', runId, reason: 'Research stopped.' });
    } else if (!emitter.isTerminal()) {
      emitter.forward({
        type: 'run_failed',
        runId,
        error: 'The operation could not be completed.',
      });
    }
    await step(abort.signal.aborted ? 'CANCELLED' : 'FAILED');
    throw err;
  } finally {
    clearTimeout(deadline);
    await journalWrite;
    active.delete(runId);
  }
}
