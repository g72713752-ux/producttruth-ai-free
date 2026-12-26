'use client';
import { useEffect, useRef, useState } from 'react';
import {
  PanelLeft,
  Plus,
  Search,
  Brain,
  Settings,
  Archive,
  ChartNoAxesColumn,
  Scale,
  ChevronDown,
  ArrowUpRight,
  ArrowUp,
  Paperclip,
  Layers,
  Sun,
  Moon,
  ShieldCheck,
  FileText,
  MessagesSquare,
  ScanSearch,
  Ellipsis,
  Pin,
  Trash2,
  Pencil,
  X,
  Check,
  Square,
  Download,
  LogOut,
  MessageSquare,
  Command,
  ChevronsUpDown,
  BookOpen,
  Sparkles,
  SlidersHorizontal,
} from 'lucide-react';
import { useAuth } from '@/lib/auth-context';
import { apiFetch, ensureCsrfToken, getApiBaseUrl, hasSessionHint } from '@/lib/api-client';
import { Entry, exportReport, type Message } from './messages';
import { AgentActivityPanel } from './activity';
import {
  applyAgentEvent,
  beginAgentRequest,
  createAgentActivityState,
  markInterrupted,
  markReconnecting,
  setActivityDisplayMode,
  setActivityExpanded,
  type AgentActivityState,
  type AgentStreamEnvelope,
} from '@/lib/agent-activity';
import { resumeAgentRunStream, streamAgentRequest } from '@/lib/agent-stream';
import { Brand, Star, Waves, SourceLogo } from './visual';
import './agent.css';

type Chat = { id: string; title: string; pinned?: boolean; archived?: boolean };
type Workspace = {
  sources: { id: string; stored: number; sample: number }[];
  products: { id: string; name: string }[];
  memory: boolean;
};
type Upload = { name: string; text: string };
type PendingApproval = {
  id: string;
  summary: string;
  detail: string;
  target: string;
  createdAt: string;
};
const suggestions = [
  {
    icon: ScanSearch,
    title: 'Research a product',
    sub: 'Explore strengths and weaknesses',
    question: 'Research the sample Amazon headphones. What are the strengths and weaknesses?',
  },
  {
    icon: Scale,
    title: 'Compare products',
    sub: 'Find meaningful differences',
    question:
      'Compare both synthetic sample products on Amazon and Flipkart. What do the reviews tell us?',
  },
  {
    icon: MessagesSquare,
    title: 'Analyze feedback',
    sub: 'Identify patterns in customer reviews',
    question: 'What recurring complaints appear in the sample Flipkart smartphone reviews?',
  },
  {
    icon: FileText,
    title: 'Create a report',
    sub: 'Generate an evidence-backed report',
    question: 'Create a research report on the sample smartphone, with supporting reviews.',
  },
];
const api = <T,>(path: string, body?: unknown) =>
  apiFetch<T>('/assistant/' + path, body ? { method: 'POST', body: JSON.stringify(body) } : {});
export default function AssistantPage() {
  const { user, theme, toggleTheme, refreshSession, logout, loading } = useAuth();
  const [side, show] = useState(false),
    [panel, setPanel] = useState(''),
    [menu, setMenu] = useState(''),
    [filter, search] = useState(''),
    [chats, setChats] = useState<Chat[]>([]),
    [id, setId] = useState(''),
    [messages, setMessages] = useState<Message[]>([]),
    [query, setQuery] = useState(''),
    [file, setFile] = useState<Upload>(),
    [space, setSpace] = useState<Workspace>(),
    [notes, setNotes] = useState<string[]>([]),
    [approvals, setApprovals] = useState<PendingApproval[]>([]),
    [source, setSource] = useState(''),
    [product, select] = useState(''),
    [error, setError] = useState(''),
    [work, busy] = useState(false),
    [activity, setActivity] = useState<AgentActivityState>(() => createAgentActivityState()),
    [delta, stream] = useState(''),
    [run, setRun] = useState(''),
    [pending, setPending] = useState('');
  const runSessionSaved = useRef('');
  const activityExpandedRef = useRef(false);
  const retryKey = useRef<{ id: string; question: string; key: string } | undefined>(undefined);
  const input = useRef<HTMLTextAreaElement>(null),
    upload = useRef<HTMLInputElement>(null),
    bottom = useRef<HTMLDivElement>(null),
    scroll = useRef<HTMLDivElement>(null);
  const guest = !user || user.email.endsWith('@guest.invalid');
  const current = chats.find((c) => c.id === id);
  const empty = !messages.length && !pending && activity.lifecycle === 'IDLE';
  const fail = (e: unknown) =>
    setError(e instanceof Error ? e.message : 'Something went wrong. Please retry.');
  async function session() {
    if (!hasSessionHint()) {
      await apiFetch('/auth/guest', { method: 'POST' });
      await refreshSession();
    }
  }
  async function rememberRun(runId: string) {
    setRun(runId);
    if (runSessionSaved.current === runId) return;
    runSessionSaved.current = runId;
    sessionStorage.setItem('empiric.run', runId);
    let owner = user?.userId;
    if (!owner) {
      try {
        owner = (await apiFetch<{ user: { userId: string } }>('/auth/me')).user.userId;
      } catch {
        owner = undefined;
      }
    }
    if (retryKey.current) {
      sessionStorage.setItem(
        'empiric.retry',
        JSON.stringify({ ...retryKey.current, owner, runId }),
      );
    }
  }
  async function stopRun() {
    if (!run) return;
    try {
      await api('runs/' + run + '/stop', {});
    } catch (e) {
      fail(e);
    }
  }
  function applyContentDelta(event: { delta?: string; replace?: boolean }) {
    if (typeof event.delta !== 'string') return;
    stream((current) => (event.replace ? event.delta! : current + event.delta));
  }
  function handleStreamEvent(event: AgentStreamEnvelope) {
    setActivity((prev) => applyAgentEvent(prev, event));
    if (typeof event.runId === 'string' && event.runId) void rememberRun(event.runId);
    if (typeof event.event_id === 'string' && event.event_id) {
      sessionStorage.setItem('empiric.lastEventId', event.event_id);
    }
    if (event.type === 'content' || event.type === 'assistant_delta') {
      applyContentDelta(event as { delta?: string; replace?: boolean });
    }
  }
  async function load() {
    const [history, workspace] = await Promise.all([
      api<{ items: Chat[] }>('conversations'),
      api<Workspace>('workspace'),
    ]);
    setChats(history.items);
    setSpace(workspace);
  }
  async function openChat(cid: string) {
    if (work) return;
    setPanel('');
    setMenu('');
    show(false);
    setError('');
    const data = cid ? (await api<{ messages: Message[] }>('conversations/' + cid)).messages : [];
    setMessages(data);
    setId(cid);
    setQuery('');
    select('');
    setFile(undefined);
    activityExpandedRef.current = false;
    setActivity(createAgentActivityState(cid || null));
    localStorage.setItem('empiric.chat', cid);
    setTimeout(() => {
      bottom.current?.scrollIntoView();
      if (!cid) input.current?.focus();
    }, 50);
  }
  async function manage(cid: string, body: object) {
    await api('manage/' + cid, body);
    setMenu('');
    await load();
  }
  async function recover() {
    const cid = localStorage.getItem('empiric.chat');
    if (!cid) return;
    await openChat(cid);
    const runId = sessionStorage.getItem('empiric.run');
    if (!runId) return;
    const draft = JSON.parse(sessionStorage.getItem('empiric.retry') || 'null');
    if (draft?.id && draft.id !== cid) return;
    if (draft?.owner && user?.userId && draft.owner !== user.userId) return;
    busy(true);
    setRun(runId);
    setActivity({
      ...createAgentActivityState(cid),
      lifecycle: 'RECONNECTING',
      connectionState: 'reconnecting',
      isAgentRunning: true,
      activeStatus: 'Reconnecting...',
      runId,
      executionStartedAt: new Date().toISOString(),
    });
    try {
      const result = await resumeAgentRunStream({
        baseUrl: getApiBaseUrl(),
        runId,
        lastEventId: sessionStorage.getItem('empiric.lastEventId'),
        callbacks: {
          onEvent: (event) => handleStreamEvent(event),
          onReconnecting: () => setActivity((prev) => markReconnecting(prev)),
          onReconnected: () =>
            setActivity((prev) => ({
              ...prev,
              lifecycle: 'AGENT_RUNNING',
              connectionState: 'connected',
              reconnectAttempt: 0,
              activeStatus: prev.activeStatus === 'Reconnecting...' ? null : prev.activeStatus,
            })),
          onInterrupted: (message) => setActivity((prev) => markInterrupted(prev, message)),
        },
      });
      if (result.completed) {
        const data = await api<{ messages: Message[] }>('conversations/' + cid);
        setMessages(data.messages);
        setActivity(createAgentActivityState(cid));
      } else if (result.cancelled) {
        const data = await api<{ messages: Message[] }>('conversations/' + cid);
        setMessages(data.messages);
        if (draft?.question) setQuery(draft.question);
      } else {
        if (draft?.question) {
          retryKey.current = draft;
          setQuery(draft.question);
        }
        setError('Research interrupted. Resubmit the question to continue.');
        setActivity((prev) =>
          markInterrupted(prev, result.errorMessage ?? 'Research interrupted. Please retry.'),
        );
      }
      sessionStorage.removeItem('empiric.run');
      sessionStorage.removeItem('empiric.retry');
      sessionStorage.removeItem('empiric.lastEventId');
    } finally {
      busy(false);
      setRun('');
      setPending('');
      stream('');
    }
  }
  useEffect(() => {
    if (loading || !user) return;
    load().catch(fail);
    if (!work && !id) recover().catch(() => localStorage.removeItem('empiric.chat'));
  }, [user?.userId, loading]);
  useEffect(() => {
    const keys = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setPanel('');
        setMenu('');
        show(false);
      }
      if (e.ctrlKey || e.metaKey) {
        if (e.key.toLowerCase() === 'k') {
          e.preventDefault();
          dialog('Search conversations');
        }
        if (e.shiftKey && e.key.toLowerCase() === 'o') {
          e.preventDefault();
          void openChat('');
        }
      }
    };
    document.addEventListener('keydown', keys);
    return () => document.removeEventListener('keydown', keys);
  }, [work]);
  useEffect(() => {
    const el = input.current;
    if (el) {
      el.style.height = 'auto';
      el.style.height = Math.min(160, el.scrollHeight) + 'px';
    }
  }, [query]);
  async function memories() {
    await session();
    const m = await api<{ user: { entries: string[] }; pendingApprovals?: PendingApproval[] }>(
      'memory',
    );
    setNotes(m.user.entries);
    setApprovals(m.pendingApprovals ?? []);
    await load();
  }
  async function reviewApproval(id: string, action: 'approve' | 'reject') {
    try {
      await session();
      await api(`memory/pending/${id}/${action}`, {});
      await memories();
    } catch (e) {
      fail(e);
    }
  }
  function dialog(name: string) {
    setMenu('');
    search('');
    setPanel(name);
    show(false);
    if (name === 'Memory' && user) memories().catch(fail);
    if (name === 'Sources' && !space) session().then(load).catch(fail);
  }
  async function preference(data: object) {
    try {
      await session();
      await api('preferences', data);
      await memories();
    } catch (e) {
      fail(e);
    }
  }
  async function attach(f?: File) {
    if (!f) return;
    if (f.size > 40000 || !f.size || !/(\.txt|\.md|\.json|\.csv)$/i.test(f.name)) {
      setError('Choose a nonempty TXT, MD, CSV or JSON file up to 40 KB.');
      return;
    }
    try {
      const text = new TextDecoder('utf-8', { fatal: true }).decode(await f.arrayBuffer());
      if (/\.json$/i.test(f.name)) JSON.parse(text);
      if (!text.trim() || text.includes('\0')) throw Error();
      setFile({ text, name: f.name });
      setError('');
      input.current?.focus();
    } catch {
      setError('Unable to read that file. Check its content and UTF-8 encoding.');
    }
  }
  async function send(text = query) {
    const question = text.trim() || (file ? 'Summarize this file' : '');
    if (!question || work || loading) return;
    setError('');
    busy(true);
    stream('');
    setPending(question);
    setMenu('');
    setQuery('');
    runSessionSaved.current = '';
    activityExpandedRef.current = false;
    sessionStorage.removeItem('empiric.lastEventId');
    setActivity(beginAgentRequest(createAgentActivityState(id || null), id || null));
    let cid = id;
    let completed = false;
    try {
      await session();
      if (!cid) {
        cid = (await api<Chat>('conversations', { title: question.slice(0, 76) })).id;
        setId(cid);
        localStorage.setItem('empiric.chat', cid);
        setActivity((prev) => ({ ...prev, conversationId: cid }));
      }
      const existing = retryKey.current;
      const key =
        existing?.id === cid && existing.question === question ? existing.key : crypto.randomUUID();
      retryKey.current = { id: cid, question, key };
      const payload = {
        question,
        conversationId: cid,
        idempotencyKey: key,
        sourceIds: source ? [source] : [],
        productIds: product ? [product] : undefined,
        file,
      };
      const csrfToken = await ensureCsrfToken();
      const result = await streamAgentRequest({
        baseUrl: getApiBaseUrl(),
        payload,
        csrfToken,
        onEvent: (event) => handleStreamEvent(event),
        onReconnecting: () => setActivity((prev) => markReconnecting(prev)),
        onReconnected: () =>
          setActivity((prev) => ({
            ...prev,
            lifecycle: 'AGENT_RUNNING',
            connectionState: 'connected',
            reconnectAttempt: 0,
            activeStatus: prev.activeStatus === 'Reconnecting...' ? null : prev.activeStatus,
          })),
        onInterrupted: (message) => setActivity((prev) => markInterrupted(prev, message)),
      });
      if (result.cancelled) {
        const data = await api<{ messages: Message[] }>('conversations/' + cid);
        retryKey.current = undefined;
        setMessages(data.messages);
        setQuery(question);
      } else if (!result.completed) {
        throw Error(
          result.errorMessage ?? 'Research interrupted. Check the conversation and retry.',
        );
      } else {
        const data = await api<{ messages: Message[] }>('conversations/' + cid);
        retryKey.current = undefined;
        setMessages(data.messages);
        setFile(undefined);
        await load();
        completed = true;
      }
    } catch (e) {
      setQuery(question);
      fail(e);
    } finally {
      busy(false);
      setRun('');
      setPending('');
      stream('');
      sessionStorage.removeItem('empiric.run');
      sessionStorage.removeItem('empiric.retry');
      sessionStorage.removeItem('empiric.lastEventId');
      if (completed) {
        setActivity((prev) => createAgentActivityState(prev.conversationId ?? cid ?? null));
      }
      setTimeout(() => {
        const last = scroll.current?.querySelector('.userline:last-of-type');
        if (last) last.scrollIntoView({ block: 'start' });
        else
          scroll.current
            ?.querySelectorAll('.userline')
            .item((scroll.current?.querySelectorAll('.userline').length ?? 1) - 1)
            ?.scrollIntoView({ block: 'start' });
      }, 50);
    }
  }
  function chatRow(c: Chat) {
    return (
      <div className="chatrow" data-current={c.id === id} key={c.id}>
        <button disabled={work} onClick={() => openChat(c.id).catch(fail)}>
          {c.pinned ? <Pin /> : <MessageSquare />}
          <span>{c.title}</span>
        </button>
        <button title="Conversation menu" onClick={() => setMenu(menu === c.id ? '' : c.id)}>
          <Ellipsis />
        </button>
        {menu === c.id && (
          <div className="pop">
            <button
              onClick={() => {
                const title = prompt('Rename conversation', c.title)?.trim();
                if (title) manage(c.id, { title }).catch(fail);
              }}
            >
              <Pencil />
              Rename
            </button>
            <button onClick={() => manage(c.id, { pinned: !c.pinned }).catch(fail)}>
              <Pin />
              {c.pinned ? 'Unpin' : 'Pin'}
            </button>
            <button onClick={() => manage(c.id, { archived: !c.archived }).catch(fail)}>
              <Archive />
              {c.archived ? 'Restore' : 'Archive'}
            </button>
            <button
              onClick={async () => {
                if (confirm('Delete this conversation and its messages?'))
                  try {
                    await manage(c.id, { remove: true });
                    if (c.id === id) await openChat('');
                  } catch (e) {
                    fail(e);
                  }
              }}
            >
              <Trash2 />
              Delete
            </button>
          </div>
        )}
      </div>
    );
  }
  const filtered = chats.filter(
    (c) =>
      !!c.archived === (panel === 'Archived') &&
      c.title.toLowerCase().includes(filter.toLowerCase()),
  );
  const account = (
    <>
      <a href="/overview">
        <BookOpen />
        About EMPIRIC
      </a>
      {guest ? (
        <>
          <a href="/login">Sign in</a>
          <a href="/signup">Create account</a>
        </>
      ) : (
        <>
          <a href="/dashboard">Dashboard</a>
          <a href="/settings">Account settings</a>
        </>
      )}
      {user && (
        <button
          onClick={() => {
            if (
              !guest ||
              confirm('End this guest session? Guest history cannot be recovered after sign out.')
            ) {
              void logout().then(() => {
                localStorage.removeItem('empiric.chat');
                location.reload();
              });
            }
          }}
        >
          <LogOut />
          Sign out
        </button>
      )}
    </>
  );
  return (
    <div
      className={'emp ' + (side ? 'switch' : '')}
      onClick={() => menu && setMenu('')}
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault();
        void attach(e.dataTransfer.files[0]);
      }}
    >
      {side && (
        <button className="shade" aria-label="Close navigation" onClick={() => show(false)} />
      )}
      <aside
        onClick={(e) => {
          if ((e.target as HTMLElement).closest('.chatrow,.account')) e.stopPropagation();
        }}
      >
        <div className="brand">
          <Brand />
          EMPIRIC
          <button title="Collapse sidebar" onClick={() => show(!side)}>
            <PanelLeft size={18} />
          </button>
        </div>
        <button className="new" disabled={work} onClick={() => openChat('')}>
          <Plus />
          New conversation
        </button>
        <button className="nav find" onClick={() => dialog('Search conversations')}>
          <Search />
          Search chats
          <kbd>
            <Command size={12} /> K
          </kbd>
        </button>
        <h4>Workspace</h4>
        <button className="nav selected" disabled={work} onClick={() => openChat('')}>
          <Sparkles />
          Trust Agent
        </button>
        {(
          [
            ['Analyze', '/analyze', ChartNoAxesColumn],
            ['Compare', '/compare', Scale],
          ] as const
        ).map(([name, href, Icon]) => (
          <a
            key={name}
            className="nav"
            href={href}
            onClick={async (e) => {
              if (!user) {
                e.preventDefault();
                try {
                  await session();
                  location.assign(href);
                } catch {
                  location.assign('/login');
                }
              }
            }}
          >
            <Icon />
            {name}
          </a>
        ))}
        <div className="separator" />
        <h4>
          Recent chats
          <button title="Archived chats" onClick={() => dialog('Archived')}>
            <Archive size={15} />
          </button>
        </h4>
        <div className="hist">
          {chats
            .filter((c) => !c.archived)
            .sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned))
            .map(chatRow)}
          {!chats.some((c) => !c.archived) && <p>No conversations yet</p>}
        </div>
        <button className="nav" onClick={() => dialog('Memory')}>
          <Brain />
          Memory
        </button>
        <button className="nav" onClick={() => dialog('Settings')}>
          <Settings />
          Settings
        </button>
        <div className="account" onClick={(e) => e.stopPropagation()}>
          {menu === 'account' && <div className="pop">{account}</div>}
          <button onClick={() => setMenu(menu === 'account' ? '' : 'account')}>
            <b>{guest ? 'G' : user?.email?.[0]?.toUpperCase() || 'U'}</b>
            <span>
              {guest ? 'Guest user' : user?.email.split('@')[0]}
              <small>Personal workspace</small>
            </span>
            <ChevronsUpDown size={16} />
          </button>
        </div>
      </aside>
      <main>
        <div className="top">
          <button className="reopen" title="Open sidebar" onClick={() => show(!side)}>
            <PanelLeft size={19} />
          </button>
          <strong>{current?.title || 'New conversation'}</strong>
          <span className="status">
            <i />
            {work ? 'Working' : 'Ready'}
          </span>
          <div className="right">
            {!empty && messages.length > 0 && (
              <button title="Export conversation" onClick={() => exportReport(messages)}>
                <Download size={17} />
              </button>
            )}
            <button className="sourceTop" onClick={() => dialog('Sources')}>
              <SourceLogo id="amazon" />
              <SourceLogo id="flipkart" />
              <span>Sources</span>
              <ChevronDown size={14} />
            </button>
            <button className="theme" title="Toggle theme" onClick={toggleTheme}>
              {theme === 'light' ? <Moon /> : <Sun />}
            </button>
          </div>
        </div>
        <div className={'body ' + (empty ? 'empty' : 'thread')} ref={scroll}>
          {empty ? (
            <div className="welcome">
              <div className="art">
                <Waves />
                <Star size={67} />
              </div>
              <h1>What would you like to research?</h1>
              <p>Ask a question, investigate a product, or give me a task to complete.</p>
            </div>
          ) : (
            <div className="conversation">
              {messages.map((m, i) => (
                <Entry
                  key={m.id}
                  message={m}
                  initialActivityExpanded={i === messages.length - 1 && activityExpandedRef.current}
                  edit={() => {
                    setQuery(m.content);
                    input.current?.focus();
                  }}
                  retry={() => send(messages[i - 1]?.content)}
                  feedback={(vote) => manage(id, { feedback: { message: m.id, vote } })}
                />
              ))}
              {pending && (
                <div className="userline">
                  <div>{pending}</div>
                </div>
              )}
              {(work ||
                ['FAILED', 'CANCELLED', 'INTERRUPTED', 'RECONNECTING'].includes(
                  activity.lifecycle,
                )) &&
                activity.lifecycle !== 'IDLE' && (
                  <AgentActivityPanel
                    state={activity}
                    onToggle={() =>
                      setActivity((prev) => {
                        const next = !prev.expanded;
                        activityExpandedRef.current = next;
                        return setActivityExpanded(prev, next);
                      })
                    }
                    onCancel={run ? () => void stopRun() : undefined}
                    onSetMode={(mode) => setActivity((prev) => setActivityDisplayMode(prev, mode))}
                  />
                )}
              {delta && <article>{delta}</article>}
              {!work && messages.at(-1)?.citations?.length ? (
                <div className="follow">
                  {[
                    'What are its weaknesses?',
                    'What are its strengths?',
                    'Create a report on it',
                  ].map((t) => (
                    <button key={t} onClick={() => send(t)}>
                      {t}
                    </button>
                  ))}
                </div>
              ) : null}
              <div ref={bottom} />
            </div>
          )}
          <div className="dock">
            {error && (
              <div role="alert">
                {error}
                <button title="Dismiss" onClick={() => setError('')}>
                  <X size={15} />
                </button>
              </div>
            )}
            <div className="composer" onClick={(e) => e.stopPropagation()}>
              {file && (
                <div className="file">
                  <FileText size={16} />
                  {file.name}
                  <button title="Remove file" onClick={() => setFile(undefined)}>
                    <X size={15} />
                  </button>
                </div>
              )}
              <textarea
                rows={1}
                ref={input}
                aria-label="Message EMPIRIC"
                placeholder="Message EMPIRIC..."
                value={query}
                maxLength={1000}
                disabled={work}
                onFocus={() => setMenu('')}
                onPaste={(e) => {
                  if (e.clipboardData.files[0]) {
                    e.preventDefault();
                    void attach(e.clipboardData.files[0]);
                  }
                }}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    void send();
                  }
                }}
              />
              <div className="tools">
                <input
                  hidden
                  type="file"
                  accept=".txt,.md,.json,.csv"
                  ref={upload}
                  onChange={(e) => {
                    void attach(e.target.files?.[0]);
                    e.target.value = '';
                  }}
                />
                <button
                  className="attach"
                  title="Attach TXT, MD, CSV or JSON (40 KB)"
                  onClick={() => upload.current?.click()}
                >
                  <Paperclip size={18} />
                </button>
                <button className="auto" onClick={() => dialog('Sources')}>
                  <Layers size={16} />
                  {source ? (source === 'amazon' ? 'Amazon' : 'Flipkart') : 'Auto sources'}
                  <ChevronDown size={14} />
                </button>
                {!!space?.products.length && (
                  <button
                    className="picked"
                    title="Choose stored product"
                    onClick={() => dialog('Sources')}
                  >
                    <SlidersHorizontal size={15} />
                    {product ? 'Product selected' : 'Products'}
                  </button>
                )}
                {work ? (
                  <button
                    title="Stop generation"
                    className="submit"
                    disabled={!run}
                    onClick={() => void stopRun()}
                  >
                    <Square size={14} fill="currentColor" />
                  </button>
                ) : (
                  <button
                    className="submit"
                    title="Send message"
                    disabled={(!query.trim() && !file) || loading}
                    onClick={() => send()}
                  >
                    <ArrowUp size={22} />
                  </button>
                )}
              </div>
            </div>
            {empty && (
              <div className="suggestions">
                {suggestions.map(({ title, sub, icon: Icon, question }) => (
                  <button
                    key={title}
                    onClick={() => {
                      setQuery(
                        product
                          ? title + ' for the selected product. Include supporting evidence.'
                          : question,
                      );
                      input.current?.focus();
                    }}
                  >
                    <span>
                      <b>
                        <Icon size={19} />
                      </b>
                      <ArrowUpRight size={16} />
                    </span>
                    <strong>{title}</strong>
                    <small>{sub}</small>
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
        <footer>
          <ShieldCheck size={14} />
          EMPIRIC can make mistakes. Important findings include supporting evidence.
        </footer>
      </main>
      {panel && (
        <div
          className="overlay"
          onClick={(e) => {
            if (e.currentTarget === e.target) setPanel('');
          }}
        >
          <section role="dialog" aria-modal="true" aria-label={panel} className="modal">
            <header>
              {panel}
              <button title="Close" onClick={() => setPanel('')}>
                <X size={20} />
              </button>
            </header>
            {panel === 'Sources' ? (
              <>
                <p>
                  Choose a source for research. Samples are synthetic and separate from stored
                  reviews.
                </p>
                {['', 'amazon', 'flipkart'].map((s, i) => {
                  const data = space?.sources.find((x) => x.id === s);
                  return (
                    <button className="option" key={s} onClick={() => setSource(s)}>
                      {s ? <SourceLogo id={s} /> : <Layers />}
                      <span>
                        {['Automatic', 'Amazon', 'Flipkart'][i]}
                        <small>
                          {s
                            ? data
                              ? `${data.stored} stored reviews · ${data.sample} synthetic samples`
                              : 'Loading coverage…'
                            : 'Select sources based on your question'}
                        </small>
                      </span>
                      {source === s && <Check />}
                    </button>
                  );
                })}
                {!!space?.products.length && (
                  <select
                    aria-label="Product"
                    value={product}
                    onChange={(e) => select(e.target.value)}
                  >
                    <option value="">Detect product automatically</option>
                    {space.products.map((i) => (
                      <option key={i.id} value={i.id}>
                        {i.name}
                      </option>
                    ))}
                  </select>
                )}
                <button className="new" onClick={() => setPanel('')}>
                  Done
                </button>
              </>
            ) : panel === 'Settings' ? (
              <>
                <button className="option" onClick={toggleTheme}>
                  {theme === 'light' ? <Moon /> : <Sun />}Use {theme === 'light' ? 'dark' : 'light'}{' '}
                  theme
                </button>
                <button className="option" onClick={() => dialog('Archived')}>
                  <Archive />
                  Archived conversations
                </button>
                <button className="option" onClick={() => dialog('Memory')}>
                  <Brain />
                  Memory
                </button>
                <div className="optionlist">{account}</div>
              </>
            ) : (
              <>
                {panel === 'Memory' && (
                  <>
                    <p>
                      Save short preferences for future conversations. Say “Remember I prefer brief
                      answers” or add a note below. Don’t include secrets. Turning memory off keeps
                      existing notes.
                    </p>
                    <label>
                      <input
                        type="checkbox"
                        checked={space?.memory ?? true}
                        onChange={(e) =>
                          preference({ action: 'toggle', enabled: e.target.checked })
                        }
                      />{' '}
                      Use memory
                    </label>
                    <button
                      className="option"
                      disabled={space?.memory === false}
                      onClick={() => {
                        const content = prompt('Preference to remember');
                        if (content) preference({ action: 'add', content });
                      }}
                    >
                      <Plus />
                      Add preference
                    </button>
                    {approvals.length > 0 && (
                      <div className="pending">
                        <p>Pending memory approvals</p>
                        {approvals.map((approval) => (
                          <div className="note" key={approval.id}>
                            <span>
                              {approval.summary}
                              {approval.detail && approval.detail !== approval.summary
                                ? ` — ${approval.detail}`
                                : ''}
                            </span>
                            <button
                              title="Approve memory update"
                              onClick={() => reviewApproval(approval.id, 'approve')}
                            >
                              <Check size={15} />
                            </button>
                            <button
                              title="Reject memory update"
                              onClick={() => reviewApproval(approval.id, 'reject')}
                            >
                              <X size={15} />
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                  </>
                )}
                <input
                  autoFocus
                  className="searchBox"
                  placeholder="Search…"
                  value={filter}
                  onChange={(e) => search(e.target.value)}
                />
                {panel === 'Memory'
                  ? notes
                      .filter((n) => n.toLowerCase().includes(filter.toLowerCase()))
                      .map((n) => (
                        <div className="note" key={n}>
                          {n}
                          <button
                            title="Edit"
                            onClick={() => {
                              const content = prompt('Edit memory', n);
                              if (content) preference({ action: 'patch', old_text: n, content });
                            }}
                          >
                            <Pencil size={15} />
                          </button>
                          <button
                            title="Remove"
                            onClick={() =>
                              confirm('Delete preference?') &&
                              preference({ action: 'remove', old_text: n })
                            }
                          >
                            <Trash2 size={15} />
                          </button>
                        </div>
                      ))
                  : filtered.map(chatRow)}
                {!(panel === 'Memory' ? notes : filtered).length && (
                  <p>No {panel === 'Memory' ? 'preferences' : 'conversations'} found.</p>
                )}
              </>
            )}
            {error && <p role="alert">{error}</p>}
          </section>
        </div>
      )}
    </div>
  );
}
