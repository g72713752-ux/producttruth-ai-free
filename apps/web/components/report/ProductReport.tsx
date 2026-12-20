'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import {
  AlertTriangle,
  Bookmark,
  Bot,
  CheckCircle2,
  ExternalLink,
  FileDown,
  Lightbulb,
  Printer,
  ShieldAlert,
  TrendingUp,
} from 'lucide-react';
import { apiFetch, getApiBaseUrl, getStoredToken } from '@/lib/api-client';
import { Badge, Button, Card, Input } from '@/components/ui/primitives';

export interface ReportPayload {
  product: {
    id: string;
    name: string;
    brand: string | null;
    category: string | null;
  };
  listings: Array<{
    id: string;
    marketplace: string;
    external_product_id: string;
    canonical_url: string;
    country_code: string;
  }>;
  isSampleData: boolean;
  truthScore: {
    score_version: string;
    truth_score: number | null;
    confidence_score: number;
    eligibility: string;
    warning_level: string;
    customer_experience_score: number | null;
    aspect_satisfaction_score: number | null;
    experience_consistency_score: number | null;
    recent_experience_score: number | null;
    review_evidence_quality_score: number | null;
    available_components: string[];
    qualified_review_count: number;
    recent_window_days: number;
    calculated_at: string;
  } | null;
  reviewVolume: {
    totalStored: number;
    collected: number;
    qualified: number;
    rejected: number;
  };
  sentimentOverview: Record<string, number>;
  qualityOverview: Record<string, number>;
  aspectSummaries: Array<{
    id: string;
    aspect_name: string;
    positive_count: number;
    negative_count: number;
    neutral_count: number;
    mixed_count: number;
    total_mentions: number;
    aspect_score: number;
    confidence: number;
    uncertainty_note: string | null;
  }>;
  insights: Array<{
    id: string;
    insight_type: string;
    title: string;
    summary: string;
    aspect: string | null;
    review_ids: string[];
    evidence_snippets: string[];
    suspicion_level: string | null;
  }>;
  timeline: Array<{
    month: string;
    count: number;
    averageRating: number | null;
  }>;
}

export function ProductHeader({
  report,
  onSaveToggle,
}: {
  report: ReportPayload;
  onSaveToggle?: () => void;
}) {
  return (
    <Card className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
      <div className="space-y-1.5">
        <div className="flex flex-wrap items-center gap-2">
          {report.listings.map((l) => (
            <Badge key={l.id} tone="info">
              {l.marketplace.toUpperCase()} ({l.country_code}) • {l.external_product_id}
            </Badge>
          ))}
          {report.isSampleData && (
            <Badge tone="warning">SAMPLE FIXTURE DATA — NOT LIVE MARKETPLACE SCRAPE</Badge>
          )}
        </div>
        <h1 className="text-2xl font-bold tracking-tight">{report.product.name}</h1>
        <p className="text-sm text-slate-600 dark:text-slate-400">
          Category: {report.product.category ?? 'general'} • Brand:{' '}
          {report.product.brand ?? 'Unspecified'}
        </p>
      </div>
      <div className="report-noprint flex flex-wrap gap-2">
        <Link href={`/products/${report.product.id}/reviews`}>
          <Button variant="outline" size="sm">
            Review Explorer
          </Button>
        </Link>
        <Link href={`/products/${report.product.id}/insights`}>
          <Button variant="outline" size="sm">
            Deep Insights
          </Button>
        </Link>
        {onSaveToggle && (
          <Button variant="secondary" size="sm" onClick={onSaveToggle}>
            <Bookmark className="h-4 w-4" />
            Save
          </Button>
        )}
        {report.listings[0] && (
          <a href={report.listings[0].canonical_url} target="_blank" rel="noreferrer">
            <Button variant="ghost" size="sm">
              Source Listing <ExternalLink className="h-3.5 w-3.5" />
            </Button>
          </a>
        )}
      </div>
    </Card>
  );
}

export function TruthScoreCard({ report }: { report: ReportPayload }) {
  const ts = report.truthScore;
  const score = ts?.truth_score;
  const tone =
    score === null || score === undefined
      ? 'warning'
      : score >= 75
        ? 'success'
        : score >= 55
          ? 'info'
          : 'danger';

  return (
    <Card className="space-y-4">
      <div className="flex items-start justify-between">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wider text-slate-500">
            Deterministic Truth Score ({ts?.score_version ?? 'v1.0.0'})
          </p>
          <p className="mt-1 text-4xl font-bold">
            {score !== null && score !== undefined ? `${score}` : 'Ineligible'}
            {score !== null && score !== undefined && (
              <span className="text-base font-normal text-slate-500"> / 100</span>
            )}
          </p>
        </div>
        <Badge tone={tone}>{ts?.eligibility ?? 'INELIGIBLE'}</Badge>
      </div>
      {ts?.warning_level && ts.warning_level !== 'NONE' && (
        <div className="flex items-center gap-2 rounded-lg bg-amber-50 p-2.5 text-xs text-amber-900 dark:bg-amber-950/40 dark:text-amber-200">
          <AlertTriangle className="h-4 w-4 shrink-0" />
          <span>
            {ts.warning_level === 'LOW_VOLUME'
              ? `Preliminary score (${ts.qualified_review_count} qualified reviews; 20+ recommended).`
              : `Insufficient qualified reviews (${ts.qualified_review_count}/10 minimum) to publish Truth Score.`}
          </span>
        </div>
      )}
      {ts && (
        <div className="grid grid-cols-2 gap-2 text-xs text-slate-600 dark:text-slate-400">
          <div>Customer Experience: {ts.customer_experience_score ?? 'N/A'}</div>
          <div>Aspect Satisfaction: {ts.aspect_satisfaction_score ?? 'N/A'}</div>
          <div>Consistency: {ts.experience_consistency_score ?? 'N/A'}</div>
          <div>
            Recent ({ts.recent_window_days}d): {ts.recent_experience_score ?? 'Unavailable'}
          </div>
          <div>Evidence Quality: {ts.review_evidence_quality_score ?? 'N/A'}</div>
        </div>
      )}
    </Card>
  );
}

export function ConfidenceIndicator({ report }: { report: ReportPayload }) {
  const confidence = report.truthScore?.confidence_score ?? 0;
  return (
    <Card className="space-y-3">
      <p className="text-xs font-semibold uppercase tracking-wider text-slate-500">
        Evidence Confidence (Statistical)
      </p>
      <div className="flex items-baseline justify-between">
        <span className="text-3xl font-bold">{confidence}%</span>
        <Badge tone={confidence >= 70 ? 'success' : confidence >= 45 ? 'warning' : 'danger'}>
          {confidence >= 70 ? 'High Coverage' : confidence >= 45 ? 'Moderate' : 'Low Coverage'}
        </Badge>
      </div>
      <div className="h-2.5 w-full overflow-hidden rounded-full bg-slate-200 dark:bg-slate-800">
        <div
          className="h-full rounded-full bg-sky-600 transition-all"
          style={{ width: `${Math.min(100, Math.max(0, confidence))}%` }}
        />
      </div>
      <p className="text-xs text-slate-500">
        Calculated deterministically from qualified volume, completeness, recency, and integrity —
        never from model self-confidence.
      </p>
    </Card>
  );
}

export function ReviewVolumeCard({ report }: { report: ReportPayload }) {
  return (
    <Card className="space-y-3">
      <p className="text-xs font-semibold uppercase tracking-wider text-slate-500">
        Review Pipeline Volume
      </p>
      <div className="grid grid-cols-2 gap-3">
        <div>
          <div className="text-2xl font-bold">{report.reviewVolume.collected}</div>
          <div className="text-xs text-slate-500">Collected</div>
        </div>
        <div>
          <div className="text-2xl font-bold text-emerald-600">{report.reviewVolume.qualified}</div>
          <div className="text-xs text-slate-500">Qualified</div>
        </div>
        <div>
          <div className="text-2xl font-bold text-amber-600">
            {report.qualityOverview.DUPLICATE ?? 0}
          </div>
          <div className="text-xs text-slate-500">Duplicates</div>
        </div>
        <div>
          <div className="text-2xl font-bold text-red-600">{report.reviewVolume.rejected}</div>
          <div className="text-xs text-slate-500">Rejected Raw</div>
        </div>
      </div>
    </Card>
  );
}

export function SentimentOverview({ report }: { report: ReportPayload }) {
  const entries = Object.entries(report.sentimentOverview);
  const total = entries.reduce((sum, [, count]) => sum + count, 0) || 1;
  return (
    <Card className="space-y-3">
      <h2 className="text-base font-semibold">Sentiment Distribution (AI Classified)</h2>
      <div className="space-y-2">
        {entries.map(([label, count]) => {
          const pct = Math.round((count / total) * 100);
          return (
            <div key={label} className="space-y-1">
              <div className="flex justify-between text-xs">
                <span className="font-medium">{label}</span>
                <span>
                  {count} ({pct}%)
                </span>
              </div>
              <div className="h-2 w-full rounded-full bg-slate-100 dark:bg-slate-800">
                <div
                  className="h-full rounded-full bg-slate-800 dark:bg-sky-400"
                  style={{ width: `${pct}%` }}
                />
              </div>
            </div>
          );
        })}
      </div>
    </Card>
  );
}

export function AspectBreakdown({ report }: { report: ReportPayload }) {
  return (
    <Card className="space-y-3">
      <h2 className="text-base font-semibold">Aspect Satisfaction Breakdown</h2>
      {report.aspectSummaries.length === 0 ? (
        <p className="text-sm text-slate-500">No aspect mentions extracted yet.</p>
      ) : (
        <div className="space-y-3">
          {report.aspectSummaries.map((aspect) => (
            <div key={aspect.id} className="space-y-1">
              <div className="flex items-center justify-between text-sm">
                <span className="font-medium capitalize">
                  {aspect.aspect_name.replace(/_/g, ' ')}
                </span>
                <span className="text-xs text-slate-500">
                  {aspect.aspect_score}/100 ({aspect.total_mentions} mentions)
                </span>
              </div>
              <div className="h-2 w-full rounded-full bg-slate-100 dark:bg-slate-800">
                <div
                  className="h-full rounded-full bg-emerald-600"
                  style={{ width: `${Math.min(100, aspect.aspect_score)}%` }}
                />
              </div>
              {aspect.uncertainty_note && (
                <p className="text-xs text-amber-600">{aspect.uncertainty_note}</p>
              )}
            </div>
          ))}
        </div>
      )}
    </Card>
  );
}

export function TopStrengths({ report }: { report: ReportPayload }) {
  const strengths = report.insights.filter((i) => i.insight_type === 'STRENGTH');
  return (
    <Card className="space-y-3">
      <div className="flex items-center gap-2">
        <CheckCircle2 className="h-4 w-4 text-emerald-600" />
        <h2 className="text-base font-semibold">Top Evidence-Backed Strengths</h2>
      </div>
      {strengths.length === 0 ? (
        <p className="text-sm text-slate-500">No strong recurring positive aspects identified.</p>
      ) : (
        <ul className="space-y-3">
          {strengths.map((s) => (
            <li
              key={s.id}
              className="rounded-lg bg-emerald-50/60 p-3 text-sm dark:bg-emerald-950/30"
            >
              <div className="font-medium">{s.title}</div>
              <p className="mt-1 text-xs text-slate-600 dark:text-slate-300">{s.summary}</p>
              {s.evidence_snippets[0] && (
                <blockquote className="mt-2 border-l-2 border-emerald-500 pl-2 text-xs italic text-slate-600 dark:text-slate-400">
                  &ldquo;{s.evidence_snippets[0]}&rdquo; ({s.review_ids.length} reviews)
                </blockquote>
              )}
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

export function TopWeaknesses({ report }: { report: ReportPayload }) {
  const weaknesses = report.insights.filter((i) => i.insight_type === 'WEAKNESS');
  return (
    <Card className="space-y-3">
      <div className="flex items-center gap-2">
        <AlertTriangle className="h-4 w-4 text-red-600" />
        <h2 className="text-base font-semibold">Reported Weaknesses & Complaints</h2>
      </div>
      {weaknesses.length === 0 ? (
        <p className="text-sm text-slate-500">No recurring negative aspect patterns found.</p>
      ) : (
        <ul className="space-y-3">
          {weaknesses.map((w) => (
            <li key={w.id} className="rounded-lg bg-red-50/60 p-3 text-sm dark:bg-red-950/30">
              <div className="font-medium">{w.title}</div>
              <p className="mt-1 text-xs text-slate-600 dark:text-slate-300">{w.summary}</p>
              {w.evidence_snippets[0] && (
                <blockquote className="mt-2 border-l-2 border-red-500 pl-2 text-xs italic text-slate-600 dark:text-slate-400">
                  &ldquo;{w.evidence_snippets[0]}&rdquo; ({w.review_ids.length} reviews)
                </blockquote>
              )}
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

export function FeatureRequestEvidence({ report }: { report: ReportPayload }) {
  const requests = report.insights.filter((insight) => insight.insight_type === 'FEATURE_REQUEST');
  return (
    <Card className="space-y-3">
      <div className="flex items-center gap-2">
        <Lightbulb className="h-4 w-4 text-amber-600" />
        <h2 className="text-base font-semibold">Customer Feature Requests</h2>
      </div>
      {requests.length === 0 ? (
        <p className="text-sm text-slate-500">
          No explicit feature requests were found in the qualified reviews.
        </p>
      ) : (
        requests.map((request) => (
          <div key={request.id} className="space-y-3">
            <p className="text-sm text-slate-600 dark:text-slate-300">{request.summary}</p>
            <ul className="space-y-2">
              {request.evidence_snippets.map((snippet, index) => {
                const reviewId = request.review_ids[index];
                return (
                  <li
                    key={`${request.id}-${reviewId ?? index}`}
                    className="rounded-lg bg-amber-50/60 p-3 text-sm dark:bg-amber-950/20"
                  >
                    <blockquote className="border-l-2 border-amber-500 pl-2 text-xs italic text-slate-600 dark:text-slate-300">
                      &ldquo;{snippet}&rdquo;
                    </blockquote>
                    {reviewId && (
                      <Link
                        className="mt-2 inline-block text-xs font-medium text-sky-700 hover:underline dark:text-sky-300"
                        href={`/products/${report.product.id}/reviews?reviewId=${encodeURIComponent(reviewId)}`}
                      >
                        Inspect source review
                      </Link>
                    )}
                  </li>
                );
              })}
            </ul>
          </div>
        ))
      )}
    </Card>
  );
}

export function SuspiciousActivity({ report }: { report: ReportPayload }) {
  const suspicious = report.insights.filter((i) => i.insight_type === 'SUSPICIOUS_ACTIVITY');
  return (
    <Card className="space-y-2">
      <div className="flex items-center gap-2">
        <ShieldAlert className="h-4 w-4 text-amber-600" />
        <h2 className="text-base font-semibold">Suspicious Pattern Signals</h2>
      </div>
      {suspicious.length === 0 ? (
        <p className="text-sm text-emerald-700 dark:text-emerald-400">
          LOW_SUSPICION — No unusual duplicate templates, rating contradictions, or review bursts
          detected.
        </p>
      ) : (
        suspicious.map((item) => (
          <div key={item.id} className="space-y-1 text-sm">
            <Badge tone="warning">{item.suspicion_level ?? 'NOTICE'}</Badge>
            <p className="text-xs text-slate-600 dark:text-slate-300">{item.summary}</p>
          </div>
        ))
      )}
    </Card>
  );
}

export function ReviewTimeline({ report }: { report: ReportPayload }) {
  const trendInsight = report.insights.find((i) => i.insight_type === 'TREND');
  return (
    <Card className="space-y-3">
      <div className="flex items-center gap-2">
        <TrendingUp className="h-4 w-4 text-sky-600" />
        <h2 className="text-base font-semibold">Review Volume & Rating Timeline</h2>
      </div>
      {trendInsight && (
        <p className="text-xs text-slate-600 dark:text-slate-400">{trendInsight.summary}</p>
      )}
      {report.timeline.length === 0 ? (
        <p className="text-sm text-slate-500">No dated reviews available for timeline.</p>
      ) : (
        <div className="flex flex-wrap gap-2">
          {report.timeline.map((b) => (
            <div
              key={b.month}
              className="rounded-lg border border-slate-200 px-3 py-2 text-xs dark:border-slate-800"
            >
              <div className="font-semibold">{b.month}</div>
              <div>{b.count} reviews</div>
              <div className="text-slate-500">Avg: {b.averageRating ?? 'N/A'}★</div>
            </div>
          ))}
        </div>
      )}
    </Card>
  );
}

export function EvidenceExplorer({ productId }: { productId: string }) {
  return (
    <Card className="report-noprint flex items-center justify-between">
      <div>
        <h2 className="text-base font-semibold">Verify Individual Review Evidence</h2>
        <p className="text-xs text-slate-500">
          Inspect source marketplace ratings alongside separate model classifications.
        </p>
      </div>
      <Link href={`/products/${productId}/reviews`}>
        <Button size="sm">Open Review Explorer</Button>
      </Link>
    </Card>
  );
}

export function ProductAssistant({ productId }: { productId: string }) {
  const [question, setQuestion] = useState('');
  const [answer, setAnswer] = useState<string | null>(null);
  const [citations, setCitations] = useState<Array<{ reviewId: string; snippet: string }>>([]);
  const [asking, setAsking] = useState(false);

  async function handleAsk(e: React.FormEvent) {
    e.preventDefault();
    if (!question.trim()) return;
    setAsking(true);
    try {
      const res = await apiFetch<{
        message: { content: string };
        verifiedCitations: Array<{ reviewId: string; snippet: string }>;
      }>('/assistant/ask', {
        method: 'POST',
        body: JSON.stringify({ productIds: [productId], question }),
      });
      setAnswer(res.message.content);
      setCitations(res.verifiedCitations);
    } finally {
      setAsking(false);
    }
  }

  return (
    <Card className="report-noprint space-y-3">
      <div className="flex items-center gap-2">
        <Bot className="h-4 w-4 text-sky-600" />
        <h2 className="text-base font-semibold">Ask About This Product (Evidence-Grounded)</h2>
      </div>
      <form onSubmit={handleAsk} className="flex gap-2">
        <Input
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
          placeholder="e.g. What do buyers complain about most?"
        />
        <Button type="submit" disabled={asking}>
          {asking ? 'Checking...' : 'Ask'}
        </Button>
      </form>
      {answer && (
        <div className="space-y-2 rounded-lg bg-slate-50 p-3 text-sm dark:bg-slate-800/60">
          <p>{answer}</p>
          {citations.length > 0 && (
            <div className="space-y-1 text-xs text-slate-500">
              <div className="font-semibold">Verified Source Citations:</div>
              {citations.map((c) => (
                <div key={c.reviewId}>
                  • [{c.reviewId.slice(0, 8)}] &ldquo;{c.snippet}&rdquo;
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </Card>
  );
}

export function ProductReport({
  report,
  onSaveToggle,
}: {
  report: ReportPayload;
  onSaveToggle?: () => void;
}) {
  const [exportingCsv, setExportingCsv] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);

  async function handleCsvExport() {
    setExportingCsv(true);
    setExportError(null);
    try {
      const token = getStoredToken();
      const response = await fetch(
        `${getApiBaseUrl()}/products/${encodeURIComponent(report.product.id)}/report.csv`,
        { headers: token ? { Authorization: `Bearer ${token}` } : undefined },
      );
      if (!response.ok) throw new Error('Unable to export report CSV.');

      const url = URL.createObjectURL(await response.blob());
      const link = document.createElement('a');
      link.href = url;
      link.download = `producttruth-report-${report.product.id}.csv`;
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (error) {
      setExportError(error instanceof Error ? error.message : 'Unable to export report CSV.');
    } finally {
      setExportingCsv(false);
    }
  }

  return (
    <div className="product-report space-y-6">
      <div className="report-export-controls report-noprint flex flex-wrap justify-end gap-2">
        <Button variant="outline" size="sm" onClick={handleCsvExport} disabled={exportingCsv}>
          <FileDown className="h-4 w-4" />
          {exportingCsv ? 'Preparing CSV…' : 'Download CSV'}
        </Button>
        <Button variant="outline" size="sm" onClick={() => window.print()}>
          <Printer className="h-4 w-4" />
          Save as PDF
        </Button>
      </div>
      {exportError && (
        <p className="report-noprint text-right text-sm text-red-600" role="alert">
          {exportError}
        </p>
      )}
      <ProductHeader report={report} onSaveToggle={onSaveToggle} />
      <div className="grid gap-4 md:grid-cols-3">
        <TruthScoreCard report={report} />
        <ConfidenceIndicator report={report} />
        <ReviewVolumeCard report={report} />
      </div>
      <div className="grid gap-4 md:grid-cols-2">
        <SentimentOverview report={report} />
        <AspectBreakdown report={report} />
      </div>
      <div className="grid gap-4 md:grid-cols-2">
        <TopStrengths report={report} />
        <TopWeaknesses report={report} />
      </div>
      <FeatureRequestEvidence report={report} />
      <div className="grid gap-4 md:grid-cols-2">
        <SuspiciousActivity report={report} />
        <ReviewTimeline report={report} />
      </div>
      <EvidenceExplorer productId={report.product.id} />
      <ProductAssistant productId={report.product.id} />
    </div>
  );
}
