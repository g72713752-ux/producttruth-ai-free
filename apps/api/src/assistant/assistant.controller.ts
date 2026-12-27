import {
  active,
  catalog,
  documentSchema,
  executeResearch,
  safeNote,
  type Progress,
} from '../agent-runtime/research-workflow';
import { journal } from '../agent-runtime/journal';
import { agentRunHub, eventIdOf } from '../agent-runtime/agent-events';
import type { AgentStreamEvent } from '../agent-runtime/agent.types';
import { sample } from '../evidence/research';
import {
  Body,
  BadRequestException,
  Controller,
  ForbiddenException,
  Get,
  Headers,
  HttpException,
  Logger,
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
import { MemoryToolInputSchema } from '@producttruth/hermes-memory';
import { SUPPORTED_MARKETPLACES } from '@producttruth/shared-contracts';
import { AgentRuntimeService } from '../agent-runtime/agent-runtime.service';
import { AuthGuard, CurrentUser } from '../auth/auth.guards';
import { DataStoreService } from '../common/data-store.service';
import type { AuthUserContext } from '../common/data-store.types';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { userFacingAIFailureMessage } from '../common/ai-error-message';

import { PipelineRunnerService } from '../jobs/pipeline-runner.service';
import { EvidenceService } from '../evidence/evidence.service';

export const CreateConversationSchema = z.object({
  title: z.string().trim().min(1).max(160).optional(),
  productIds: z.array(z.string().uuid()).max(4).default([]),
});

export const AskAssistantSchema = z.object({
  conversationId: z.string().uuid().optional(),
  productIds: z.array(z.string().uuid()).max(4).optional(),
  sourceIds: z.array(z.enum(SUPPORTED_MARKETPLACES)).max(2).optional(),
  file: documentSchema.optional(),
  question: z.string().trim().min(1).max(1000),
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
  private readonly logger = new Logger(AssistantController.name);

  constructor(
    private readonly store: DataStoreService,
    private readonly pipelineRunner: PipelineRunnerService,
    private readonly agentRuntime: AgentRuntimeService,
    private readonly evidence: EvidenceService,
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

  @Get('sources')
  @ApiOperation({ summary: 'List implemented evidence sources and current data coverage' })
  async listSources(@CurrentUser() user: AuthUserContext) {
    const items = await this.evidence.listSources(user.userId);
    return { items, total: items.length };
  }

  @Get('workspace')
  async workspace(@CurrentUser() u: AuthUserContext) {
    const uid = u.userId;
    const products = await catalog(this.store, uid);
    const ids = products.map((i) => i.id);
    const sources = await Promise.all(
      SUPPORTED_MARKETPLACES.map(async (id) => ({
        id,
        stored: await this.store.repositories.assistant.countReviewsForSource(ids, id),
        sample: sample(id).length,
      })),
    );
    return {
      sources,
      products: products.map(({ id, name }) => ({ id, name })),
      memory:
        this.store.config.MEMORY_ENABLED &&
        (await journal.read(uid, 'settings', 'memory')).disabled !== true,
    };
  }
  @Post('preferences')
  async preferences(@CurrentUser() u: AuthUserContext, @Body() raw: unknown) {
    const schema = z.discriminatedUnion('action', [
      z.object({ action: z.literal('toggle'), enabled: z.boolean() }),
      z.object({ action: z.literal('add'), content: safeNote }),
      z.object({
        action: z.literal('patch'),
        old_text: z.string().min(1).max(500),
        content: safeNote,
      }),
      z.object({ action: z.literal('remove'), old_text: z.string().min(1).max(500) }),
    ]);
    const parsed = schema.safeParse(raw);
    if (!parsed.success) throw new BadRequestException('Enter a short, non-sensitive preference.');
    const b = parsed.data;
    if (b.action === 'toggle') {
      await journal.write(u.userId, 'settings', 'memory', { disabled: !b.enabled });
      return { success: true };
    }
    const entries = (await this.agentRuntime.getMemoryOverview(u.userId)).user.entries;
    if ('old_text' in b && !entries.includes(b.old_text)) throw new BadRequestException();
    if ('content' in b && entries.includes(b.content)) return { success: true };
    const res = await this.agentRuntime.mutateMemory({
      userId: u.userId,
      args: { ...b, target: 'user' },
      writeApprovalOverride: false,
    });
    if (!res.success) throw new BadRequestException('This preference could not be updated.');
    return { success: true };
  }
  @Get('runs/:id')
  async status(@CurrentUser() u: AuthUserContext, @Param('id') id: string) {
    const item = await journal.read(u.userId, 'run', id);
    return { ...item, running: active.get(id)?.user === u.userId };
  }
  @Post('runs/:id/stop')
  stop(@CurrentUser() u: AuthUserContext, @Param('id') id: string) {
    const task = active.get(id);
    if (!task || task.user !== u.userId) throw new NotFoundException();
    this.logger.log(
      JSON.stringify({ event: 'agent.cancel.requested', runId: id, userId: u.userId }),
    );
    task.abort.abort();
    this.agentRuntime.cancelRun(u.userId, id);
    return { cancelled: true };
  }

  @Get('runs/:id/stream')
  @ApiOperation({ summary: 'Resume an authenticated agent run event stream from Last-Event-ID' })
  async resumeRunStream(
    @CurrentUser() u: AuthUserContext,
    @Param('id') id: string,
    @Query('lastEventId') queryLastEventId: string | undefined,
    @Headers('last-event-id') headerLastEventId: string | undefined,
    @Res() response: Response,
  ): Promise<void> {
    const run = await journal.read(u.userId, 'run', id);
    const activeTask = active.get(id);
    if (Object.keys(run).length === 0 && !agentRunHub.has(id, u.userId) && !activeTask) {
      throw new NotFoundException({ errorCode: 'RUN_NOT_FOUND', message: 'Run not found.' });
    }
    if (activeTask && activeTask.user !== u.userId) {
      throw new ForbiddenException({ errorCode: 'FORBIDDEN', message: 'Access denied.' });
    }
    const lastEventId =
      (queryLastEventId || headerLastEventId || '').trim().slice(0, 200) || undefined;
    response.status(200);
    response.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    response.setHeader('Cache-Control', 'no-cache, no-transform');
    response.setHeader('Connection', 'keep-alive');
    response.setHeader('X-Accel-Buffering', 'no');
    response.flushHeaders();
    this.logger.log(
      JSON.stringify({
        event: 'agent.stream.resumed',
        runId: id,
        userId: u.userId,
        lastEventId: lastEventId ?? null,
      }),
    );

    const writeSse = (event: AgentStreamEvent) => {
      if (response.writableEnded || response.destroyed) return;
      const eventId = 'event_id' in event && event.event_id ? String(event.event_id) : '';
      const idLine = eventId ? `id: ${eventId}\n` : '';
      response.write(`${idLine}event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
      (response as Response & { flush?: () => void }).flush?.();
    };
    const sentIds = new Set<string>();
    const writeOnce = (event: AgentStreamEvent) => {
      if (
        !event ||
        typeof event !== 'object' ||
        typeof (event as { type?: unknown }).type !== 'string'
      )
        return;
      const eid = eventIdOf(event);
      if (eid) {
        if (sentIds.has(eid)) return;
        sentIds.add(eid);
      }
      writeSse(event);
    };

    const storedEvents = Array.isArray(run.events) ? (run.events as AgentStreamEvent[]) : [];
    const startIndex = lastEventId
      ? storedEvents.findIndex((event) => eventIdOf(event) === lastEventId) + 1
      : 0;
    for (let index = startIndex < 0 ? 0 : startIndex; index < storedEvents.length; index += 1) {
      writeOnce(storedEvents[index]!);
    }
    const latestStoredId = storedEvents.length
      ? eventIdOf(storedEvents[storedEvents.length - 1]!)
      : lastEventId;

    let finished = false;
    let cleanup = () => undefined as void;
    const heartbeat = setInterval(() => {
      if (!response.writableEnded && !response.destroyed) response.write(': keep-alive\n\n');
    }, 15_000);
    const finish = () => {
      if (finished) return;
      finished = true;
      clearInterval(heartbeat);
      cleanup();
      if (!response.writableEnded && !response.destroyed) response.end();
      this.logger.log(JSON.stringify({ event: 'agent.stream.closed', runId: id }));
    };
    response.flushHeaders();
    response.on('close', () => {
      clearInterval(heartbeat);
      cleanup();
      this.logger.log(JSON.stringify({ event: 'agent.stream.disconnected', runId: id, finished }));
    });

    const unsubscribe = agentRunHub.subscribe(
      id,
      u.userId,
      lastEventId ?? latestStoredId,
      writeOnce,
      finish,
    );
    if (unsubscribe) {
      cleanup = () => unsubscribe();
      if (finished) unsubscribe();
      return;
    }
    const terminalState = ['COMPLETED', 'CANCELLED', 'FAILED'].includes(String(run.state));
    if (terminalState) {
      finish();
      return;
    }
    if (activeTask && activeTask.user === u.userId) {
      let pollTimer: ReturnType<typeof setTimeout> | undefined;
      const poll = async () => {
        if (finished) return;
        const latest = await journal.read(u.userId, 'run', id);
        const events = Array.isArray(latest.events) ? (latest.events as AgentStreamEvent[]) : [];
        for (const event of events) writeOnce(event);
        const done = ['COMPLETED', 'CANCELLED', 'FAILED'].includes(String(latest.state));
        if (done || !active.get(id)) finish();
        else pollTimer = setTimeout(() => void poll(), 400);
      };
      cleanup = () => {
        if (pollTimer) clearTimeout(pollTimer);
      };
      void poll();
      return;
    }
    writeOnce({
      type: 'error',
      event_id: `evt_resume_${id.slice(0, 8)}`,
      runId: id,
      code: 'AGENT_EXECUTION_INTERRUPTED',
      message: 'The operation was interrupted. Please retry.',
      timestamp: new Date().toISOString(),
    });
    finish();
  }
  @Post('manage/:id')
  async manage(@CurrentUser() u: AuthUserContext, @Param('id') id: string, @Body() input: unknown) {
    const repo = this.store.repositories.assistant;
    const conv = await repo.getConversationById(id);
    if (!conv || conv.user_id !== u.userId) throw new NotFoundException();
    const parse = z
      .object({
        title: z.string().trim().min(1).max(120).optional(),
        pinned: z.boolean().optional(),
        archived: z.boolean().optional(),
        remove: z.literal(true).optional(),
        feedback: z.object({ message: z.string().uuid(), vote: z.enum(['up', 'down']) }).optional(),
      })
      .safeParse(input);
    if (!parse.success) throw new BadRequestException();
    const { title, remove, feedback, ...flags } = parse.data;
    if (feedback) {
      if (
        !(await repo.listMessages(id)).some(
          (m) => m.id === feedback.message && m.role === 'assistant',
        )
      )
        throw new NotFoundException();
      await journal.write(u.userId, 'feedback', feedback.message, { vote: feedback.vote });
      return { success: true };
    }
    if (remove || title) {
      if ([...active.values()].some((a) => a.chat === id))
        throw new BadRequestException('Stop the running task first.');
      if (this.store.supabaseAdmin) {
        const table = this.store.supabaseAdmin.from('assistant_conversations');
        const { error } = await (remove ? table.delete() : table.update({ title: title! }))
          .eq('user_id', u.userId)
          .eq('id', id);
        if (error) throw new BadRequestException();
      } else
        this.store.mutateLocalState((s) => {
          if (remove) {
            s.assistantConversations = s.assistantConversations.filter((c) => c.id !== id);
            s.assistantMessages = s.assistantMessages.filter((m) => m.conversation_id !== id);
          } else {
            const c = s.assistantConversations.find((v) => v.id === id);
            if (c && title) c.title = title;
          }
        });
    }
    await journal.write(
      u.userId,
      'chat',
      id,
      remove ? {} : { ...(await journal.read(u.userId, 'chat', id)), ...flags },
    );
    return { success: true };
  }
  @Post('conversations')
  @ApiOperation({ summary: 'Start a new evidence-grounded shopping assistant conversation' })
  async createConversation(
    @CurrentUser() user: AuthUserContext,
    @Body(new ZodValidationPipe(CreateConversationSchema))
    body: z.infer<typeof CreateConversationSchema>,
  ) {
    if (body.productIds.length) {
      const allowed = await catalog(this.store, user.userId);
      if (body.productIds.some((id) => !allowed.some((i) => i.id === id)))
        throw new ForbiddenException();
    }
    return this.store.repositories.assistant.createConversation({
      userId: user.userId,
      productIds: body.productIds,
      title: body.title ?? 'EMPIRIC Research Session',
    });
  }

  @Get('conversations')
  @ApiOperation({ summary: 'List assistant conversations for the authenticated user' })
  async listConversations(@CurrentUser() user: AuthUserContext) {
    const items = await this.store.repositories.assistant.listConversationsForUser(user.userId);
    return {
      items: await Promise.all(
        items.map(async (i) => ({ ...i, ...(await journal.read(user.userId, 'chat', i.id)) })),
      ),
      total: items.length,
    };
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
    onEvent?: (event: Progress) => void,
  ) {
    return executeResearch(
      this.store,
      this.agentRuntime,
      this.evidence,
      () => this.pipelineRunner.resolveAIProvider(),
      user,
      body,
      onEvent,
    );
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
    response.setHeader('X-Accel-Buffering', 'no');
    response.flushHeaders();
    this.logger.log(
      JSON.stringify({
        event: 'agent.stream.connected',
        userId: user.userId,
        conversationId: body.conversationId ?? null,
      }),
    );

    // Keep the SSE connection alive while long-running agent tools (for example
    // full-review live product analysis) are executing. Without periodic bytes,
    // browsers/proxies can time out an otherwise successful request.
    const heartbeat = setInterval(() => {
      if (!response.writableEnded && !response.destroyed) {
        response.write(': keep-alive\n\n');
      }
    }, 15_000);
    let finished = false;
    response.on('close', () => {
      if (!finished)
        this.logger.log(
          JSON.stringify({
            event: 'agent.stream.disconnected',
            userId: user.userId,
            conversationId: body.conversationId ?? null,
          }),
        );
    });

    const writeEvent = (event: AgentStreamEvent) => {
      if (response.writableEnded || response.destroyed) return;
      const eventId = 'event_id' in event && event.event_id ? String(event.event_id) : '';
      const idLine = eventId ? `id: ${eventId}\n` : '';
      response.write(`${idLine}event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
      (response as Response & { flush?: () => void }).flush?.();
    };

    try {
      await this.ask(user, body, (event) => {
        writeEvent(event as AgentStreamEvent);
      });
      finished = true;
      this.logger.log(
        JSON.stringify({
          event: 'agent.stream.completed',
          userId: user.userId,
          conversationId: body.conversationId ?? null,
        }),
      );
    } catch (error) {
      const cancelled =
        error instanceof Error && /\b(?:cancelled|canceled|aborted)\b/i.test(error.message);
      if (cancelled) return;
      const responseBody = error instanceof HttpException ? error.getResponse() : undefined;
      const message =
        typeof responseBody === 'string'
          ? responseBody
          : responseBody && typeof responseBody === 'object' && 'message' in responseBody
            ? responseBody.message
            : userFacingAIFailureMessage(error);
      if (!(error instanceof HttpException))
        this.logger.error(
          'Assistant research stream failed.',
          error instanceof Error ? error.stack : undefined,
        );
      writeEvent({
        type: 'error',
        event_id: `evt_err_${Date.now().toString(36)}`,
        code: 'AGENT_EXECUTION_ERROR',
        statusCode: error instanceof HttpException ? error.getStatus() : 500,
        message: typeof message === 'string' ? message : 'Research failed. Please retry.',
        timestamp: new Date().toISOString(),
      });
    } finally {
      clearInterval(heartbeat);
      if (!response.writableEnded) response.end();
    }
  }
}
