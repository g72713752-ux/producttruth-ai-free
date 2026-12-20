import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  NotFoundException,
  Param,
  Post,
  Query,
  Res,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { z } from 'zod';
import {
  AssistantAnswerSchema,
  buildAssistantSystemPrompt,
  PROMPT_VERSIONS,
  wrapUntrustedReviewPayload,
} from '@producttruth/ai-contracts';
import type { Json } from '@producttruth/database-types';
import { MemoryToolInputSchema } from '@producttruth/hermes-memory';
import { AgentRuntimeService } from '../agent-runtime/agent-runtime.service';
import { AuthGuard, CurrentUser } from '../auth/auth.guards';
import { DataStoreService } from '../common/data-store.service';
import type { AuthUserContext } from '../common/data-store.types';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import type { AgentStreamEvent } from '../agent-runtime/agent.types';
import { PipelineRunnerService } from '../jobs/pipeline-runner.service';

export const CreateConversationSchema = z.object({
  title: z.string().trim().min(1).max(160).optional(),
  productIds: z.array(z.string().uuid()).min(1).max(4),
});

export const AskAssistantSchema = z.object({
  conversationId: z.string().uuid().optional(),
  productIds: z.array(z.string().uuid()).min(1).max(4).optional(),
  question: z.string().trim().min(3).max(1000),
  idempotencyKey: z.string().trim().min(1).max(200).optional(),
});

export const SearchAssistantSessionsSchema = z.object({
  q: z.string().trim().default(''),
  limit: z.coerce.number().int().min(1).max(20).optional(),
});

@ApiTags('assistant')
@ApiBearerAuth()
@UseGuards(AuthGuard)
@Controller('assistant')
export class AssistantController {
  constructor(
    private readonly store: DataStoreService,
    private readonly pipelineRunner: PipelineRunnerService,
    private readonly agentRuntime: AgentRuntimeService,
  ) {}

  @Get('memory')
  @ApiOperation({ summary: "Get the authenticated user's assistant memory overview" })
  getMemory(@CurrentUser() user: AuthUserContext) {
    return this.agentRuntime.getMemoryOverview(user.userId);
  }

  @Post('memory')
  @ApiOperation({ summary: 'Mutate the authenticated user’s assistant memory' })
  mutateMemory(
    @CurrentUser() user: AuthUserContext,
    @Body(new ZodValidationPipe(MemoryToolInputSchema)) body: z.infer<typeof MemoryToolInputSchema>,
  ) {
    return this.agentRuntime.mutateMemory({ userId: user.userId, args: body });
  }

  @Get('memory/pending')
  @ApiOperation({ summary: "List the authenticated user's pending memory approvals" })
  async listPendingMemory(@CurrentUser() user: AuthUserContext) {
    return { items: await this.agentRuntime.listPendingApprovals(user.userId) };
  }

  @Post('memory/pending/:id/approve')
  @ApiOperation({ summary: 'Approve a pending memory write' })
  approvePendingMemory(@CurrentUser() user: AuthUserContext, @Param('id') id: string) {
    return this.agentRuntime.approvePendingWrite(user.userId, id);
  }

  @Post('memory/pending/:id/reject')
  @ApiOperation({ summary: 'Reject a pending memory write' })
  rejectPendingMemory(@CurrentUser() user: AuthUserContext, @Param('id') id: string) {
    return this.agentRuntime.rejectPendingWrite(user.userId, id);
  }

  @Get('sessions/search')
  @ApiOperation({ summary: "Search the authenticated user's past assistant conversations" })
  async searchSessions(
    @CurrentUser() user: AuthUserContext,
    @Query(new ZodValidationPipe(SearchAssistantSessionsSchema))
    query: z.infer<typeof SearchAssistantSessionsSchema>,
  ) {
    const matches = await this.agentRuntime.searchUserConversations({
      userId: user.userId,
      query: query.q,
      limit: query.limit,
    });
    return { items: matches, total: matches.length };
  }

  @Post('conversations')
  @ApiOperation({ summary: 'Start a new evidence-grounded shopping assistant conversation' })
  createConversation(
    @CurrentUser() user: AuthUserContext,
    @Body(new ZodValidationPipe(CreateConversationSchema))
    body: z.infer<typeof CreateConversationSchema>,
  ) {
    const now = new Date().toISOString();
    const conv = this.store.mutateLocalState((state) => {
      const created = {
        id: this.store.newId(),
        user_id: user.userId,
        product_ids: body.productIds,
        title: body.title ?? 'ProductTruth Assistant Session',
        created_at: now,
        updated_at: now,
      };
      state.assistantConversations.push(created);
      return created;
    });

    return conv;
  }

  @Get('conversations')
  @ApiOperation({ summary: 'List assistant conversations for the authenticated user' })
  listConversations(@CurrentUser() user: AuthUserContext) {
    const items = this.store
      .readLocalState()
      .assistantConversations.filter((c) => c.user_id === user.userId)
      .sort((a, b) => b.updated_at.localeCompare(a.updated_at));
    return { items, total: items.length };
  }

  @Get('conversations/:id')
  @ApiOperation({ summary: 'Get conversation details and persisted messages' })
  getConversation(@CurrentUser() user: AuthUserContext, @Param('id') id: string) {
    const state = this.store.readLocalState();
    const conv = state.assistantConversations.find((c) => c.id === id);
    if (!conv) {
      throw new NotFoundException({
        errorCode: 'CONVERSATION_NOT_FOUND',
        message: 'Conversation not found.',
      });
    }
    if (conv.user_id !== user.userId) {
      throw new ForbiddenException({ errorCode: 'FORBIDDEN', message: 'Access denied.' });
    }
    const messages = state.assistantMessages
      .filter((m) => m.conversation_id === id)
      .sort((a, b) => a.created_at.localeCompare(b.created_at));
    return { conversation: conv, messages };
  }

  @Post('ask')
  @ApiOperation({ summary: 'Ask a question grounded strictly in stored product evidence' })
  async ask(
    @CurrentUser() user: AuthUserContext,
    @Body(new ZodValidationPipe(AskAssistantSchema)) body: z.infer<typeof AskAssistantSchema>,
    onEvent?: (event: AgentStreamEvent) => void,
  ) {
    const state = this.store.readLocalState();
    let conv = body.conversationId
      ? state.assistantConversations.find((c) => c.id === body.conversationId)
      : undefined;

    if (body.conversationId && !conv) {
      throw new NotFoundException({
        errorCode: 'CONVERSATION_NOT_FOUND',
        message: 'Conversation not found.',
      });
    }
    if (conv && conv.user_id !== user.userId) {
      throw new ForbiddenException({ errorCode: 'FORBIDDEN', message: 'Access denied.' });
    }

    const conversationProductIds = conv?.product_ids.length
      ? conv.product_ids
      : (body.productIds ?? []);
    const productIds = conversationProductIds.length
      ? conversationProductIds
      : state.products.map((product) => product.id);
    if (!conv) {
      const now = new Date().toISOString();
      conv = this.store.mutateLocalState((s) => {
        const created = {
          id: this.store.newId(),
          user_id: user.userId,
          product_ids: body.productIds ?? [],
          title: body.question.slice(0, 80),
          created_at: now,
          updated_at: now,
        };
        s.assistantConversations.push(created);
        return created;
      });
    }

    const keywords = body.question
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s]/gu, ' ')
      .split(/\s+/)
      .filter((w) => w.length >= 3);

    const productById = new Map(state.products.map((product) => [product.id, product]));
    const listingById = new Map(state.productListings.map((listing) => [listing.id, listing]));
    const listingIds = new Set(
      state.productListings
        .filter((listing) => productIds.includes(listing.product_id))
        .map((listing) => listing.id),
    );

    const candidateReviews = state.reviews
      .filter((r) => listingIds.has(r.product_listing_id))
      .map((r) => {
        const text = `${r.title ?? ''} ${r.review_text ?? ''}`.trim();
        const product = productById.get(listingById.get(r.product_listing_id)?.product_id ?? '');
        const productName = product?.name ?? 'Unknown product';
        const lower = `${productName} ${product?.brand ?? ''} ${text}`.toLowerCase();
        const overlap = keywords.filter((kw) => lower.includes(kw)).length;
        return {
          reviewId: r.id,
          rating: r.rating,
          reviewDate: r.review_date,
          productName,
          snippet: text.slice(0, 260),
          overlap,
        };
      })
      .sort(
        (a, b) => b.overlap - a.overlap || (b.reviewDate ?? '').localeCompare(a.reviewDate ?? ''),
      )
      .slice(0, 8);

    const latestScoresByProduct = new Map<string, (typeof state.truthScores)[number]>();
    for (const score of state.truthScores) {
      if (!productIds.includes(score.product_id)) continue;
      const current = latestScoresByProduct.get(score.product_id);
      if (!current || score.calculated_at > current.calculated_at) {
        latestScoresByProduct.set(score.product_id, score);
      }
    }
    const truthScores = Array.from(latestScoresByProduct.values())
      .sort((a, b) => b.calculated_at.localeCompare(a.calculated_at))
      .slice(0, 12);
    const latestAnalysisByProduct = new Map(
      truthScores.map((score) => [score.product_id, score.analysis_job_id]),
    );
    const aspectStats = state.productAspectSummaries
      .filter(
        (aspect) =>
          productIds.includes(aspect.product_id) &&
          latestAnalysisByProduct.get(aspect.product_id) === aspect.analysis_job_id,
      )
      .slice(0, 48);

    const aiProvider = this.pipelineRunner.resolveAIProvider();
    if (this.store.config.AGENT_ENABLED) {
      return this.agentRuntime.runAgentTurn({
        userId: user.userId,
        userRole: user.role,
        conversation: conv,
        productIds,
        question: body.question,
        aiProvider,
        candidateReviews,
        aspectStats,
        truthScores,
        idempotencyKey: body.idempotencyKey,
        onEvent,
      });
    }

    const aiRes = await aiProvider.generateStructured({
      taskType: 'ASSISTANT_RESPONSE',
      promptVersion: PROMPT_VERSIONS.ASSISTANT,
      systemInstruction: buildAssistantSystemPrompt(),
      userPayload: wrapUntrustedReviewPayload({
        question: body.question,
        truthScores,
        aspectStats,
        evidenceReviews: candidateReviews,
      }),
      schema: AssistantAnswerSchema,
    });

    // Validate cited review IDs strictly against retrieved candidateReviews
    const allowedReviewIds = new Set(candidateReviews.map((c) => c.reviewId));
    const citedReviewIds =
      aiRes.data.citedReviewIds.length > 0
        ? aiRes.data.citedReviewIds
        : candidateReviews.slice(0, 3).map((candidate) => candidate.reviewId);
    const verifiedCitations = citedReviewIds
      .filter((id) => allowedReviewIds.has(id))
      .map((id) => {
        const match = candidateReviews.find((c) => c.reviewId === id)!;
        return {
          reviewId: id,
          rating: match.rating,
          reviewDate: match.reviewDate,
          productName: match.productName,
          snippet: match.snippet,
        };
      });

    const userMsgTime = new Date().toISOString();
    const assistantMsgTime = new Date(Date.now() + 1).toISOString();

    const savedAssistantMessage = this.store.mutateLocalState((s) => {
      s.assistantMessages.push({
        id: this.store.newId(),
        conversation_id: conv!.id,
        role: 'user',
        content: body.question,
        citations: [],
        insufficient_evidence: false,
        model_metadata: null,
        created_at: userMsgTime,
      });

      const assistantMsg = {
        id: this.store.newId(),
        conversation_id: conv!.id,
        role: 'assistant' as const,
        content: aiRes.data.answer,
        citations: verifiedCitations as unknown as Json,
        insufficient_evidence: aiRes.data.insufficientEvidence || candidateReviews.length === 0,
        model_metadata: {
          providerId: aiRes.providerId,
          model: aiRes.model,
          promptVersion: aiRes.promptVersion,
          durationMs: aiRes.durationMs,
        } as unknown as Json,
        created_at: assistantMsgTime,
      };
      s.assistantMessages.push(assistantMsg);

      const targetConv = s.assistantConversations.find((c) => c.id === conv!.id);
      if (targetConv) targetConv.updated_at = assistantMsgTime;

      s.usageLedger.push({
        id: this.store.newId(),
        user_id: user.userId,
        analysis_job_id: null,
        scraping_run_id: null,
        provider: aiRes.providerId,
        resource_type: 'ai_assistant',
        units: aiRes.tokenUsage?.totalTokens ?? 0,
        estimated_cost_usd: aiRes.estimatedCostUsd ?? 0,
        actual_cost_usd: aiRes.estimatedCostUsd ?? 0,
        currency: 'USD',
        metadata: {
          model: aiRes.model,
          promptVersion: aiRes.promptVersion,
          durationMs: aiRes.durationMs,
        },
        created_at: assistantMsgTime,
      });

      return assistantMsg;
    });

    return {
      conversationId: conv.id,
      message: savedAssistantMessage,
      keyTakeaways: aiRes.data.keyTakeaways,
      verifiedCitations,
    };
  }

  @Post('ask/stream')
  @ApiOperation({ summary: 'Stream an assistant response and agent lifecycle events' })
  async streamAsk(
    @CurrentUser() user: AuthUserContext,
    @Body(new ZodValidationPipe(AskAssistantSchema)) body: z.infer<typeof AskAssistantSchema>,
    @Res() response: Response,
  ): Promise<void> {
    response.status(200);
    response.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    response.setHeader('Cache-Control', 'no-cache, no-transform');
    response.setHeader('Connection', 'keep-alive');

    try {
      let emittedAgentEvent = false;
      const result = await this.ask(user, body, (event) => {
        emittedAgentEvent = true;
        response.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
      });

      if (!emittedAgentEvent) {
        const runId = 'runId' in result ? result.runId : this.store.newId();
        const insufficientEvidence =
          'insufficientEvidence' in result
            ? result.insufficientEvidence
            : result.message.insufficient_evidence;
        const memoryNotice = 'memoryNotice' in result ? result.memoryNotice : null;
        response.write(
          `event: assistant_completed\ndata: ${JSON.stringify({
            type: 'assistant_completed',
            runId,
            conversationId: result.conversationId,
            message: result.message,
            verifiedCitations: result.verifiedCitations,
            insufficientEvidence,
            memoryNotice,
            toolEvents: 'toolEvents' in result ? result.toolEvents : [],
          })}\n\n`,
        );
      }
    } finally {
      response.end();
    }
  }
}
