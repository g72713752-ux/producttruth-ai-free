'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Bot,
  Check,
  ChevronDown,
  Clock3,
  Loader2,
  Menu,
  Plus,
  Search,
  Send,
  ShieldCheck,
  Sparkles,
  X,
} from 'lucide-react';
import { AppShell } from '@/components/layout/AppShell';
import { apiFetch, getStoredToken, invalidateStoredSession } from '@/lib/api-client';

interface Citation {
  reviewId: string;
  rating: number | null;
  reviewDate?: string | null;
  productName?: string;
  snippet: string;
}

interface ToolStep {
  toolCallId: string;
  name: string;
  status: 'running' | 'complete' | 'failed';
  summary?: string;
  durationMs?: number;
}

interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  citations: Citation[];
  toolEvents: ToolStep[];
  insufficientEvidence?: boolean;
  memoryNotice?: string | null;
  status?: 'thinking' | 'writing' | 'complete' | 'failed';
}

interface ConversationSummary {
  id: string;
  title: string;
  updated_at: string;
}

const MIN_QUESTION_LENGTH = 3;
const MAX_QUESTION_LENGTH = 1000;

type AgentStreamEvent =
  | { type: 'run_started'; conversationId: string }
  | { type: 'tool_call_started'; toolCallId: string; name: string }
  | {
      type: 'tool_call_finished';
      toolCallId: string;
      name: string;
      success: boolean;
      summary: string;
      durationMs: number;
    }
  | { type: 'assistant_delta'; delta: string }
  | {
      type: 'assistant_completed';
      conversationId: string;
      message: { id: string; content: string; insufficient_evidence: boolean };
      verifiedCitations: Citation[];
      insufficientEvidence: boolean;
      memoryNotice: string | null;
      toolEvents: Array<{
        toolCallId: string;
        name: string;
        success: boolean;
        summary: string;
        durationMs: number;
      }>;
    }
  | { type: 'run_failed'; error: string }
  | { type: 'run_cancelled'; reason: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function readCitations(value: unknown): Citation[] {
  if (!Array.isArray(value)) return [];
  return value.filter(
    (item): item is Citation =>
      isRecord(item) &&
      typeof item.reviewId === 'string' &&
      typeof item.snippet === 'string' &&
      (typeof item.rating === 'number' || item.rating === null) &&
      (item.productName === undefined || typeof item.productName === 'string') &&
      (item.reviewDate === undefined ||
        item.reviewDate === null ||
        typeof item.reviewDate === 'string'),
  );
}

function readToolEvents(value: unknown): ToolStep[] {
  if (!isRecord(value) || !Array.isArray(value.toolEvents)) return [];
  return value.toolEvents.flatMap((item) => {
    if (
      !isRecord(item) ||
      typeof item.toolCallId !== 'string' ||
      typeof item.name !== 'string' ||
      typeof item.success !== 'boolean' ||
      typeof item.summary !== 'string' ||
      typeof item.durationMs !== 'number'
    ) {
      return [];
    }
    return [
      {
        toolCallId: item.toolCallId,
        name: item.name,
        status: item.success ? ('complete' as const) : ('failed' as const),
        summary: item.summary,
        durationMs: item.durationMs,
      },
    ];
  });
}

function toolLabel(name: string): string {
  if (name === 'memory') return 'Memory';
  if (name === 'session_search') return 'Conversation search';
  if (name === 'browser_exec') return 'Browser research';
  return name.replaceAll('_', ' ');
}

async function consumeAgentStream(
  response: Response,
  onEvent: (event: AgentStreamEvent) => void,
): Promise<void> {
  if (!response.ok) {
    if (response.status === 401) {
      invalidateStoredSession();
      throw new Error('Your session expired. Please sign in again.');
    }
    let message = `The request failed (${response.status}).`;
    try {
      const body: unknown = await response.json();
      if (isRecord(body) && typeof body.message === 'string') message = body.message;
    } catch {
      // Keep the HTTP status message when the server does not return JSON.
    }
    throw new Error(message);
  }

  const reader = response.body?.getReader();
  if (!reader) throw new Error('The agent stream is unavailable. Please try again.');

  const decoder = new TextDecoder();
  let buffer = '';
  let completed = false;
  const dispatch = (block: string) => {
    const data = block
      .split(/\r?\n/)
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.slice(5).trimStart())
      .join('\n');
    if (!data) return;

    const event = JSON.parse(data) as AgentStreamEvent;
    onEvent(event);
    if (event.type === 'assistant_completed') completed = true;
    if (event.type === 'run_failed') throw new Error(event.error);
    if (event.type === 'run_cancelled') throw new Error(event.reason);
  };

  while (true) {
    const { done, value } = await reader.read();
    buffer += decoder.decode(value, { stream: !done });
    let boundary = /\r?\n\r?\n/.exec(buffer);
    while (boundary) {
      dispatch(buffer.slice(0, boundary.index));
      buffer = buffer.slice(boundary.index + boundary[0].length);
      boundary = /\r?\n\r?\n/.exec(buffer);
    }
    if (done) break;
  }

  if (buffer.trim()) dispatch(buffer);
  if (!completed) throw new Error('The agent response ended before it was complete.');
}

export function AgentWorkspace() {
  const [conversations, setConversations] = useState<ConversationSummary[]>([]);
  const [conversationId, setConversationId] = useState<string | undefined>();
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [question, setQuestion] = useState('');
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(false);
  const [loadingConversationId, setLoadingConversationId] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [questionError, setQuestionError] = useState('');
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const draftId = useRef('');

  const filteredConversations = useMemo(() => {
    const query = search.trim().toLowerCase();
    return query
      ? conversations.filter((item) => item.title.toLowerCase().includes(query))
      : conversations;
  }, [conversations, search]);

  async function refreshConversations() {
    const result = await apiFetch<{ items: ConversationSummary[] }>('/assistant/conversations');
    setConversations(result.items);
  }

  useEffect(() => {
    void refreshConversations().catch((err: unknown) => {
      setError(err instanceof Error ? err.message : 'Could not load your conversations.');
    });
  }, []);

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: 'smooth' });
  }, [messages]);

  function updateDraft(update: (message: ChatMessage) => ChatMessage) {
    setMessages((current) =>
      current.map((message) => (message.id === draftId.current ? update(message) : message)),
    );
  }

  function startNewChat() {
    if (loading) return;
    setConversationId(undefined);
    setMessages([]);
    setQuestion('');
    setError('');
    setSidebarOpen(false);
  }

  async function openConversation(id: string) {
    if (loading) return;
    setLoadingConversationId(id);
    setError('');
    try {
      const result = await apiFetch<{
        conversation: ConversationSummary;
        messages: Array<{
          id: string;
          role: 'user' | 'assistant';
          content: string;
          citations: unknown;
          insufficient_evidence: boolean;
          model_metadata: unknown;
        }>;
      }>(`/assistant/conversations/${id}`);
      setConversationId(id);
      setMessages(
        result.messages.map((message) => ({
          id: message.id,
          role: message.role,
          content: message.content,
          citations: readCitations(message.citations),
          insufficientEvidence: message.insufficient_evidence,
          toolEvents: readToolEvents(message.model_metadata),
          status: 'complete',
        })),
      );
      setSidebarOpen(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load this conversation.');
    } finally {
      setLoadingConversationId(null);
    }
  }

  async function sendMessage(event: React.FormEvent) {
    event.preventDefault();
    const prompt = question.trim();
    if (loading) return;
    if (!prompt) return;
    if (prompt.length < MIN_QUESTION_LENGTH) {
      setQuestionError(`Please enter at least ${MIN_QUESTION_LENGTH} characters.`);
      return;
    }
    if (prompt.length > MAX_QUESTION_LENGTH) {
      setQuestionError(`Please keep your message under ${MAX_QUESTION_LENGTH} characters.`);
      return;
    }
    setQuestionError('');

    const messageId = `user-${Date.now()}`;
    const assistantId = `agent-${Date.now()}`;
    draftId.current = assistantId;
    setMessages((current) => [
      ...current,
      {
        id: messageId,
        role: 'user',
        content: prompt,
        citations: [],
        toolEvents: [],
      },
      {
        id: assistantId,
        role: 'assistant',
        content: '',
        citations: [],
        toolEvents: [],
        status: 'thinking',
      },
    ]);
    setQuestion('');
    setLoading(true);
    setError('');

    try {
      const token = getStoredToken();
      const response = await fetch('/api/assistant/stream', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'text/event-stream',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({
          ...(conversationId ? { conversationId } : {}),
          question: prompt,
        }),
      });

      await consumeAgentStream(response, (streamEvent) => {
        if (streamEvent.type === 'run_started') {
          setConversationId(streamEvent.conversationId);
          return;
        }
        if (streamEvent.type === 'tool_call_started') {
          updateDraft((message) => ({
            ...message,
            status: 'thinking',
            toolEvents: [
              ...message.toolEvents,
              {
                toolCallId: streamEvent.toolCallId,
                name: streamEvent.name,
                status: 'running',
              },
            ],
          }));
          return;
        }
        if (streamEvent.type === 'tool_call_finished') {
          updateDraft((message) => ({
            ...message,
            toolEvents: message.toolEvents.map((step) =>
              step.toolCallId === streamEvent.toolCallId
                ? {
                    ...step,
                    status: streamEvent.success ? 'complete' : 'failed',
                    summary: streamEvent.summary,
                    durationMs: streamEvent.durationMs,
                  }
                : step,
            ),
          }));
          return;
        }
        if (streamEvent.type === 'assistant_delta') {
          updateDraft((message) => ({
            ...message,
            status: 'writing',
            content: message.content + streamEvent.delta,
          }));
          return;
        }
        if (streamEvent.type === 'assistant_completed') {
          setConversationId(streamEvent.conversationId);
          updateDraft((message) => ({
            ...message,
            id: streamEvent.message.id,
            content: streamEvent.message.content,
            citations: streamEvent.verifiedCitations,
            insufficientEvidence: streamEvent.insufficientEvidence,
            memoryNotice: streamEvent.memoryNotice,
            toolEvents: streamEvent.toolEvents.map((step) => ({
              toolCallId: step.toolCallId,
              name: step.name,
              status: step.success ? 'complete' : 'failed',
              summary: step.summary,
              durationMs: step.durationMs,
            })),
            status: 'complete',
          }));
        }
      });
      try {
        await refreshConversations();
      } catch {
        setError('Your answer was saved, but the conversation list could not be refreshed.');
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : 'The agent could not complete this run.';
      setError(message);
      updateDraft((draft) => ({
        ...draft,
        content: draft.content || 'I could not complete that response. Please try again.',
        status: 'failed',
      }));
    } finally {
      setLoading(false);
    }
  }

  return (
    <AppShell>
      <div className="-mx-4 -my-8 flex min-h-[calc(100vh-4rem)] overflow-hidden bg-[#faf9f6] sm:-mx-6 dark:bg-[#141312]">
        <div
          className={`fixed inset-16 z-20 bg-black/30 md:hidden ${sidebarOpen ? 'block' : 'hidden'}`}
          onClick={() => setSidebarOpen(false)}
          aria-hidden="true"
        />
        <aside
          className={`${
            sidebarOpen ? 'flex' : 'hidden'
          } absolute inset-y-0 left-0 z-30 w-[min(84vw,300px)] shrink-0 flex-col border-r border-[#e7e5df] bg-[#f7f6f2] p-4 md:relative md:flex md:w-72 dark:border-[#393633] dark:bg-[#1b1a19]`}
        >
          <div className="mb-5 flex items-center justify-between">
            <div className="flex items-center gap-2 text-sm font-semibold">
              <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-blue-600 text-white">
                <Bot size={17} />
              </span>
              ProductTruth Agent
            </div>
            <button
              type="button"
              onClick={() => setSidebarOpen(false)}
              className="rounded-lg p-2 text-slate-500 hover:bg-black/5 md:hidden"
              aria-label="Close conversation sidebar"
            >
              <X size={18} />
            </button>
          </div>

          <button
            type="button"
            onClick={startNewChat}
            disabled={loading}
            className="flex items-center justify-center gap-2 rounded-xl border border-[#dedbd4] bg-white px-3 py-2.5 text-sm font-semibold shadow-sm transition hover:border-blue-300 hover:bg-blue-50 disabled:opacity-50 dark:border-[#393633] dark:bg-[#242321] dark:hover:bg-[#302e2c]"
          >
            <Plus size={16} />
            New chat
          </button>

          <label className="relative mt-5 block">
            <Search
              size={15}
              className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-slate-400"
            />
            <input
              aria-label="Search conversations"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="Search conversations"
              className="w-full rounded-xl border border-transparent bg-[#eeede9] py-2.5 pr-3 pl-9 text-sm outline-none transition focus:border-blue-300 focus:bg-white dark:bg-[#242321] dark:focus:bg-[#201f1e]"
            />
          </label>

          <div className="mt-5 min-h-0 flex-1 overflow-y-auto">
            <p className="mb-2 px-2 text-[11px] font-semibold tracking-[0.14em] text-slate-500 uppercase">
              Recent
            </p>
            <div className="space-y-1">
              {filteredConversations.map((conversation) => (
                <button
                  type="button"
                  key={conversation.id}
                  onClick={() => void openConversation(conversation.id)}
                  disabled={loading || loadingConversationId === conversation.id}
                  className={`flex w-full items-center gap-2 rounded-xl px-3 py-2.5 text-left text-sm transition hover:bg-black/5 dark:hover:bg-white/5 ${
                    conversation.id === conversationId
                      ? 'bg-white font-medium shadow-sm dark:bg-[#292725]'
                      : 'text-slate-600 dark:text-slate-300'
                  }`}
                >
                  {loadingConversationId === conversation.id ? (
                    <Loader2 className="shrink-0 animate-spin" size={15} />
                  ) : (
                    <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-blue-500" />
                  )}
                  <span className="truncate">{conversation.title}</span>
                </button>
              ))}
              {!filteredConversations.length && (
                <p className="px-2 py-3 text-xs text-slate-500">
                  {search ? 'No matching conversations.' : 'Your conversations will appear here.'}
                </p>
              )}
            </div>
          </div>

          <div className="mt-4 rounded-xl border border-[#e7e5df] bg-white/70 p-3 text-xs leading-relaxed text-slate-500 dark:border-[#393633] dark:bg-[#242321]">
            <div className="mb-1.5 flex items-center gap-1.5 font-semibold text-slate-700 dark:text-slate-200">
              <ShieldCheck size={14} className="text-green-600" />
              Evidence stays grounded
            </div>
            Answers use analyzed product data and show verified review citations.
          </div>
        </aside>

        <section className="flex min-w-0 flex-1 flex-col">
          <header className="flex h-14 shrink-0 items-center justify-between border-b border-[#e7e5df] bg-white/75 px-4 backdrop-blur sm:px-6 dark:border-[#393633] dark:bg-[#201f1e]/80">
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setSidebarOpen(true)}
                className="rounded-lg p-2 text-slate-500 hover:bg-black/5 md:hidden"
                aria-label="Open conversation sidebar"
              >
                <Menu size={18} />
              </button>
              <span className="text-sm font-semibold">Agent</span>
              <span className="hidden items-center gap-1 rounded-full bg-green-50 px-2 py-1 text-[11px] font-medium text-green-700 sm:flex dark:bg-green-950/40 dark:text-green-300">
                <span className="h-1.5 w-1.5 rounded-full bg-green-500" />
                Evidence mode
              </span>
            </div>
            <div className="flex items-center gap-2 text-xs text-slate-500">
              <Sparkles size={14} className="text-blue-600" />
              Product research
            </div>
          </header>

          <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto px-4 sm:px-8">
            {messages.length === 0 ? (
              <div className="mx-auto flex min-h-full max-w-3xl flex-col justify-center py-12">
                <div className="mb-7 flex h-12 w-12 items-center justify-center rounded-2xl bg-blue-600 text-white shadow-lg shadow-orange-900/10">
                  <Sparkles size={23} />
                </div>
                <p className="mb-2 text-sm font-semibold text-blue-700 dark:text-orange-300">
                  ProductTruth Agent
                </p>
                <h1 className="max-w-2xl text-3xl leading-tight font-semibold tracking-tight sm:text-4xl">
                  What would you like to understand?
                </h1>
                <p className="mt-3 max-w-xl text-sm leading-6 text-slate-500 sm:text-base">
                  Ask naturally. I’ll search analyzed product evidence, use relevant tools, and cite
                  the reviews behind each answer.
                </p>
                <div className="mt-8 grid gap-3 sm:grid-cols-3">
                  {[
                    'What do customers praise most?',
                    'Compare the trade-offs across my products',
                    'What issues show up repeatedly?',
                  ].map((suggestion) => (
                    <button
                      type="button"
                      key={suggestion}
                      onClick={() => setQuestion(suggestion)}
                      className="rounded-2xl border border-[#e7e5df] bg-white p-4 text-left text-sm leading-5 transition hover:-translate-y-0.5 hover:border-blue-300 hover:shadow-md dark:border-[#393633] dark:bg-[#201f1e]"
                    >
                      <span className="mb-3 block text-blue-600">
                        <Sparkles size={16} />
                      </span>
                      {suggestion}
                    </button>
                  ))}
                </div>
                <p className="mt-6 text-xs text-slate-400">
                  No product selection needed — the agent searches your analyzed catalog.
                </p>
              </div>
            ) : (
              <div className="mx-auto max-w-3xl space-y-8 py-8">
                {messages.map((message) => (
                  <article key={message.id} className="group">
                    {message.role === 'user' ? (
                      <div className="ml-auto max-w-[85%] rounded-3xl rounded-br-md bg-[#eeeae3] px-5 py-3.5 text-sm leading-6 dark:bg-[#2b2927]">
                        <p className="whitespace-pre-wrap">{message.content}</p>
                      </div>
                    ) : (
                      <div className="flex gap-3">
                        <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-blue-600 text-white">
                          <Bot size={17} />
                        </div>
                        <div className="min-w-0 flex-1 pt-1">
                          {message.status && message.status !== 'complete' && (
                            <div
                              className="mb-3 inline-flex items-center gap-2 rounded-full border border-[#e7e5df] bg-white px-3 py-1.5 text-xs text-slate-600 shadow-sm dark:border-[#393633] dark:bg-[#201f1e] dark:text-slate-300"
                              aria-live="polite"
                            >
                              <Loader2 size={13} className="animate-spin text-blue-600" />
                              {message.status === 'writing'
                                ? 'Writing an evidence-backed answer'
                                : message.toolEvents.length
                                  ? `Working with ${toolLabel(message.toolEvents[message.toolEvents.length - 1]?.name ?? 'tools')}`
                                  : 'Reviewing your question'}
                            </div>
                          )}

                          {message.toolEvents.length > 0 && (
                            <details
                              open={message.status === 'thinking'}
                              className="mb-3 overflow-hidden rounded-2xl border border-[#e7e5df] bg-white/80 dark:border-[#393633] dark:bg-[#201f1e]"
                            >
                              <summary className="flex cursor-pointer list-none items-center gap-2 px-4 py-3 text-xs font-medium text-slate-600 dark:text-slate-300">
                                <span className="flex h-5 w-5 items-center justify-center rounded-md bg-blue-50 text-blue-700 dark:bg-blue-950/50 dark:text-orange-300">
                                  <Sparkles size={12} />
                                </span>
                                {message.status && message.status !== 'complete'
                                  ? 'Agent activity'
                                  : `Completed ${message.toolEvents.length} step${message.toolEvents.length === 1 ? '' : 's'}`}
                                <ChevronDown size={14} className="ml-auto" />
                              </summary>
                              <div className="space-y-3 border-t border-[#e7e5df] px-4 py-3 dark:border-[#393633]">
                                {message.toolEvents.map((step) => (
                                  <div key={step.toolCallId} className="flex gap-2.5 text-xs">
                                    <span className="mt-0.5 text-slate-400">
                                      {step.status === 'running' ? (
                                        <Loader2 size={14} className="animate-spin text-blue-600" />
                                      ) : step.status === 'complete' ? (
                                        <Check size={14} className="text-green-600" />
                                      ) : (
                                        <X size={14} className="text-red-500" />
                                      )}
                                    </span>
                                    <span className="min-w-0 flex-1">
                                      <span className="font-semibold">{toolLabel(step.name)}</span>
                                      {step.summary && (
                                        <span className="ml-1.5 text-slate-500">
                                          {step.summary}
                                        </span>
                                      )}
                                    </span>
                                    {typeof step.durationMs === 'number' && (
                                      <span className="flex shrink-0 items-center gap-1 text-slate-400">
                                        <Clock3 size={11} />
                                        {step.durationMs < 1000
                                          ? `${step.durationMs} ms`
                                          : `${(step.durationMs / 1000).toFixed(1)} s`}
                                      </span>
                                    )}
                                  </div>
                                ))}
                              </div>
                            </details>
                          )}

                          {message.content && (
                            <p className="whitespace-pre-wrap text-[15px] leading-7 text-slate-800 dark:text-slate-100">
                              {message.content}
                            </p>
                          )}
                          {message.memoryNotice && (
                            <p className="mt-2 text-xs text-slate-500">
                              Memory: {message.memoryNotice}
                            </p>
                          )}
                          {message.insufficientEvidence && (
                            <div className="mt-3 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-200">
                              The available evidence is limited; treat this answer as tentative.
                            </div>
                          )}
                          {message.citations.length > 0 && (
                            <details className="mt-4 rounded-2xl border border-[#e7e5df] bg-white/70 dark:border-[#393633] dark:bg-[#201f1e]">
                              <summary className="flex cursor-pointer list-none items-center gap-2 px-4 py-3 text-xs font-semibold text-slate-600 dark:text-slate-300">
                                <ShieldCheck size={14} className="text-green-600" />
                                Sources · {message.citations.length} verified review
                                {message.citations.length === 1 ? '' : 's'}
                                <ChevronDown size={14} className="ml-auto" />
                              </summary>
                              <div className="space-y-3 border-t border-[#e7e5df] px-4 py-3 dark:border-[#393633]">
                                {message.citations.map((citation) => (
                                  <div
                                    key={citation.reviewId}
                                    className="border-l-2 border-blue-300 pl-3 text-xs leading-5"
                                  >
                                    <p className="font-semibold text-slate-700 dark:text-slate-200">
                                      {citation.productName ?? 'Product review'}
                                      <span className="ml-2 font-normal text-slate-500">
                                        {citation.rating ?? '?'}★
                                        {citation.reviewDate ? ` · ${citation.reviewDate}` : ''}
                                      </span>
                                    </p>
                                    <p className="mt-1 text-slate-600 dark:text-slate-400">
                                      “{citation.snippet}”
                                    </p>
                                  </div>
                                ))}
                              </div>
                            </details>
                          )}
                        </div>
                      </div>
                    )}
                  </article>
                ))}
                {error && (
                  <p role="alert" className="ml-11 text-sm text-red-600 dark:text-red-400">
                    {error}
                  </p>
                )}
              </div>
            )}
          </div>

          <div className="shrink-0 px-4 pt-3 pb-4 sm:px-8 sm:pb-6">
            {messages.length === 0 && error && (
              <p role="alert" className="mx-auto mb-2 max-w-3xl text-sm text-red-600">
                {error}
              </p>
            )}
            <form
              onSubmit={sendMessage}
              className="mx-auto max-w-3xl rounded-3xl border border-[#dedbd4] bg-white p-2 shadow-[0_8px_32px_rgba(27,25,20,0.07)] focus-within:border-blue-300 dark:border-[#393633] dark:bg-[#201f1e]"
            >
              <textarea
                aria-label="Message to ProductTruth Agent"
                value={question}
                maxLength={MAX_QUESTION_LENGTH}
                aria-invalid={Boolean(questionError)}
                aria-describedby={questionError ? 'agent-question-error' : undefined}
                onChange={(event) => {
                  setQuestion(event.target.value);
                  setQuestionError('');
                }}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && !event.shiftKey) {
                    event.preventDefault();
                    event.currentTarget.form?.requestSubmit();
                  }
                }}
                disabled={loading}
                rows={2}
                placeholder="Ask anything about products, reviews, or trade-offs"
                className="max-h-40 min-h-12 w-full resize-y bg-transparent px-3 py-2 text-sm leading-6 outline-none placeholder:text-slate-400 disabled:opacity-60"
              />
              {questionError && (
                <p
                  id="agent-question-error"
                  role="alert"
                  className="px-3 pb-2 text-xs text-red-600 dark:text-red-400"
                >
                  {questionError}
                </p>
              )}
              <div className="flex items-center justify-between px-1 pb-1">
                <span className="pl-2 text-[11px] text-slate-400">
                  Enter to send · Shift + Enter for a new line
                </span>
                <button
                  type="submit"
                  disabled={loading || !question.trim()}
                  aria-label="Send message"
                  className="flex h-9 w-9 items-center justify-center rounded-full bg-blue-600 text-white transition hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  {loading ? <Loader2 size={16} className="animate-spin" /> : <Send size={16} />}
                </button>
              </div>
            </form>
            <p className="mx-auto mt-2 max-w-3xl text-center text-[10px] text-slate-400">
              The agent can make mistakes. Verify important claims against the cited reviews.
            </p>
          </div>
        </section>
      </div>
    </AppShell>
  );
}
