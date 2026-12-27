import { useState } from 'react';
import highlight from 'rehype-highlight';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {
  Copy,
  RefreshCcw,
  ThumbsUp,
  ThumbsDown,
  Download,
  ChevronDown,
  Pencil,
  Check,
  BookOpen,
} from 'lucide-react';
import { Star } from './visual';
import {
  AgentActivityDrawer,
  activityStateFromEvents,
  activityStateFromLegacyTrace,
} from './activity';
import { shouldShowCompletedActivity } from '@/lib/agent-activity';
export type Citation = {
  reviewId: string;
  originalId?: string;
  collectedAt?: string;
  sourceId: string;
  productName: string;
  rating: number | null;
  reviewDate: string | null;
  snippet: string;
  isSample: boolean;
  sourceUrl: string | null;
};
export type Message = {
  role: string;
  id: string;
  content: string;
  citations: Citation[];
  model_metadata?: {
    trace?: string[];
    model?: string;
    activityEvents?: unknown[];
    activityCompletedAt?: string;
  };
};
export function exportReport(messages: Message[]) {
  const text = messages
    .map(
      (m) =>
        `${m.role === 'user' ? '## Question' : '## EMPIRIC'}\n\n${m.content}\n\n${(m.citations || []).map((r, i) => `[${i + 1}] ${r.productName} · ${r.sourceId} · ${r.isSample ? 'Synthetic sample' : 'Stored review'} · ${r.reviewId} · ${r.reviewDate || ''} · ${r.rating ?? '–'}/5\n${r.snippet}\n${r.sourceUrl ?? ''}`).join('\n\n')}`,
    )
    .join('\n\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type: 'text/markdown' }));
  a.download = 'EMPIRIC-research.md';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 500);
}
export function Activity({ trace, running = false }: { trace: string[]; running?: boolean }) {
  return (
    <details className="activity" open={running || undefined}>
      <summary>
        {running ? (
          <>
            <i className="spinner" />
            {trace.at(-1) || 'Waiting for activity…'}
          </>
        ) : (
          <>Research activity · {trace.length} steps</>
        )}
        <ChevronDown size={14} />
      </summary>
      {trace.map((t, i) => (
        <div key={i}>
          {running && i === trace.length - 1 ? <i className="spinner" /> : <Check size={14} />}
          {t}
        </div>
      ))}
    </details>
  );
}
export function Entry({
  message: m,
  retry,
  edit,
  feedback,
  initialActivityExpanded = false,
}: {
  message: Message;
  retry: () => void;
  edit: () => void;
  feedback: (v: string) => Promise<void>;
  initialActivityExpanded?: boolean;
}) {
  const [copied, setCopied] = useState(false),
    [vote, setVote] = useState(''),
    [activityOpen, setActivityOpen] = useState(initialActivityExpanded);
  const rows = m.citations ?? [];
  const completedActivity =
    Array.isArray(m.model_metadata?.activityEvents) && m.model_metadata.activityEvents.length
      ? activityStateFromEvents(
          m.model_metadata.activityEvents,
          m.id,
          m.model_metadata.activityCompletedAt,
        )
      : activityStateFromLegacyTrace(m.model_metadata?.trace ?? [], m.id);
  const showActivity = Boolean(
    completedActivity &&
    (shouldShowCompletedActivity(completedActivity) || (m.model_metadata?.trace?.length ?? 0) > 0),
  );
  const markdown = (
    <Markdown
      remarkPlugins={[remarkGfm]}
      rehypePlugins={[highlight]}
      components={{
        img: () => null,
        a: ({ href, children }) =>
          href?.startsWith('#record-') ? (
            <button
              className="cite"
              onClick={() => {
                const record = document.getElementById(m.id + href.slice(1)) as HTMLDetailsElement;
                if (record) {
                  (record.parentElement as HTMLDetailsElement).open = true;
                  record.open = true;
                  record.scrollIntoView({ block: 'center' });
                }
              }}
            >
              {children}
            </button>
          ) : (
            <span>{children}</span>
          ),
        pre: ({ children }) => (
          <pre>
            <button
              title="Copy code"
              onClick={(e) =>
                navigator.clipboard.writeText(e.currentTarget.parentElement?.textContent || '')
              }
            >
              <Copy size={14} />
            </button>
            {children}
          </pre>
        ),
      }}
    >
      {rows.length
        ? m.content.replace(/\[(\d+)\]/g, (r, n) =>
            rows[Number(n) - 1] ? `[${n}](#record-${n})` : r,
          )
        : m.content}
    </Markdown>
  );
  if (m.role === 'user')
    return (
      <div className="userline">
        <button title="Edit and resubmit" onClick={edit}>
          <Pencil size={15} />
        </button>
        <div>{markdown}</div>
      </div>
    );
  return (
    <section className="response">
      <header>
        <Star size={24} />
        EMPIRIC
      </header>
      {showActivity && completedActivity && (
        <AgentActivityDrawer
          state={{ ...completedActivity, expanded: activityOpen }}
          onToggle={() => setActivityOpen((open) => !open)}
        />
      )}
      <article>{markdown}</article>
      {!!rows.length && (
        <details className="records">
          <summary>
            <BookOpen size={16} />
            {rows.length} supporting records {rows.some((r) => r.isSample) && ' · Synthetic sample'}
            <ChevronDown size={15} />
          </summary>
          {rows.map((r, i) => (
            <details key={r.reviewId} id={m.id + 'record-' + (i + 1)}>
              <summary>
                [{i + 1}] {r.sourceId} · {r.rating ?? '–'}/5 · {r.productName}
                <ChevronDown size={14} />
              </summary>
              <p>{r.snippet}</p>
              <small>
                {r.isSample ? 'Synthetic sample' : 'Stored review'} · {r.originalId || r.reviewId} ·{' '}
                {r.reviewDate?.slice(0, 10)}{' '}
                {r.collectedAt ? ' · Collected ' + r.collectedAt.slice(0, 10) : ''}{' '}
                {r.sourceUrl?.startsWith('https://') && (
                  <a href={r.sourceUrl} rel="noreferrer" target="_blank">
                    Open original ↗
                  </a>
                )}
              </small>
            </details>
          ))}
        </details>
      )}
      <div className="actions">
        <button
          title="Copy response"
          onClick={async () => {
            await navigator.clipboard.writeText(m.content);
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
          }}
        >
          {copied ? <Check /> : <Copy />}
        </button>
        <button title="Regenerate" onClick={retry}>
          <RefreshCcw />
        </button>
        {['up', 'down'].map((v) => (
          <button
            title={v === 'up' ? 'Helpful' : 'Not helpful'}
            key={v}
            data-active={vote === v}
            onClick={async () => {
              await feedback(v);
              setVote(v);
            }}
          >
            {v === 'up' ? <ThumbsUp /> : <ThumbsDown />}
          </button>
        ))}
        <button title="Export response" onClick={() => exportReport([m])}>
          <Download />
        </button>
      </div>
    </section>
  );
}
