import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  NotFoundException,
  Param,
  Post,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import {
  AssistantAnswerSchema,
  buildAssistantSystemPrompt,
  PROMPT_VERSIONS,
  wrapUntrustedReviewPayload,
} from '@producttruth/ai-contracts';
import type { Json } from '@producttruth/database-types';
import { AuthGuard, CurrentUser } from '../auth/auth.guards';
import { DataStoreService } from '../common/data-store.service';
import type { AuthUserContext } from '../common/data-store.types';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { PipelineRunnerService } from '../jobs/pipeline-runner.service';

export const CreateConversationSchema = z.object({
  title: z.string().trim().min(1).max(160).optional(),
  productIds: z.array(z.string().uuid()).min(1).max(4),
});

export const AskAssistantSchema = z.object({
  conversationId: z.string().uuid().optional(),
  productIds: z.array(z.string().uuid()).min(1).max(4).optional(),
  question: z.string().trim().min(3).max(1000),
});

@ApiTags('assistant')
@ApiBearerAuth()
@UseGuards(AuthGuard)
@Controller('assistant')
export class AssistantController {
  constructor(
    private readonly store: DataStoreService,
    private readonly pipelineRunner: PipelineRunnerService,
  ) {}

  @Post('conversations')
  @ApiOperation({ summary: 'Start a new evidence-grounded shopping assistant conversation' })
  async createConversation(
    @CurrentUser() user: AuthUserContext,
    @Body(new ZodValidationPipe(CreateConversationSchema))
    body: z.infer<typeof CreateConversationSchema>,
  ) {
    return this.store.repositories.assistant.createConversation({
      userId: user.userId,
      productIds: body.productIds,
      title: body.title ?? 'ProductTruth Assistant Session',
    });
  }

  @Get('conversations')
  @ApiOperation({ summary: 'List assistant conversations for the authenticated user' })
  async listConversations(@CurrentUser() user: AuthUserContext) {
    const items = await this.store.repositories.assistant.listConversationsForUser(user.userId);
    return { items, total: items.length };
  }

  @Get('conversations/:id')
  @ApiOperation({ summary: 'Get conversation details and persisted messages' })
  async getConversation(@CurrentUser() user: AuthUserContext, @Param('id') id: string) {
    const conv = await this.store.repositories.assistant.getConversationById(id);
    if (!conv) {
      throw new NotFoundException({
        errorCode: 'CONVERSATION_NOT_FOUND',
        message: 'Conversation not found.',
      });
    }
    if (conv.user_id !== user.userId) {
      throw new ForbiddenException({ errorCode: 'FORBIDDEN', message: 'Access denied.' });
    }
    const messages = await this.store.repositories.assistant.listMessages(id);
    return { conversation: conv, messages };
  }

  @Post('ask')
  @ApiOperation({ summary: 'Ask a question grounded strictly in stored product evidence' })
  async ask(
    @CurrentUser() user: AuthUserContext,
    @Body(new ZodValidationPipe(AskAssistantSchema)) body: z.infer<typeof AskAssistantSchema>,
  ) {
    let conv = body.conversationId
      ? await this.store.repositories.assistant.getConversationById(body.conversationId)
      : null;

    if (body.conversationId && !conv) {
      throw new NotFoundException({
        errorCode: 'CONVERSATION_NOT_FOUND',
        message: 'Conversation not found.',
      });
    }
    if (conv && conv.user_id !== user.userId) {
      throw new ForbiddenException({ errorCode: 'FORBIDDEN', message: 'Access denied.' });
    }

    const productIds = conv?.product_ids ?? body.productIds ?? [];
    if (!conv) {
      conv = await this.store.repositories.assistant.createConversation({
        userId: user.userId,
        productIds,
        title: body.question.slice(0, 80),
      });
    }

    const keywords = body.question
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s]/gu, ' ')
      .split(/\s+/)
      .filter((w) => w.length >= 3);

    const { candidateReviews, aspectStats, truthScores } =
      await this.store.repositories.assistant.getGroundingContext(productIds, keywords);

    const aiProvider = this.pipelineRunner.resolveAIProvider();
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

    const allowedReviewIds = new Set(candidateReviews.map((c) => c.reviewId));
    const verifiedCitations = aiRes.data.citedReviewIds
      .filter((id) => allowedReviewIds.has(id))
      .map((id) => {
        const match = candidateReviews.find((c) => c.reviewId === id)!;
        return {
          reviewId: id,
          rating: match.rating,
          reviewDate: match.reviewDate,
          snippet: match.snippet,
        };
      });

    const savedAssistantMessage = await this.store.repositories.assistant.saveExchangeAndUsage({
      conversationId: conv.id,
      userId: user.userId,
      question: body.question,
      answer: aiRes.data.answer,
      citations: verifiedCitations as unknown as Json,
      insufficientEvidence: aiRes.data.insufficientEvidence || candidateReviews.length === 0,
      modelMetadata: {
        providerId: aiRes.providerId,
        model: aiRes.model,
        promptVersion: aiRes.promptVersion,
        durationMs: aiRes.durationMs,
      } as unknown as Json,
      providerId: aiRes.providerId,
      totalTokens: aiRes.tokenUsage?.totalTokens ?? 0,
      estimatedCostUsd: aiRes.estimatedCostUsd ?? 0,
      model: aiRes.model,
      promptVersion: aiRes.promptVersion,
      durationMs: aiRes.durationMs,
    });

    return {
      conversationId: conv.id,
      message: savedAssistantMessage,
      verifiedCitations,
      insufficientEvidence: savedAssistantMessage.insufficient_evidence,
    };
  }
}
