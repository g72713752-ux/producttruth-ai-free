'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { CheckCircle2, Loader2, XCircle } from 'lucide-react';
import {
  JOB_STATUSES,
  TERMINAL_JOB_STATUSES,
  type JobStatus,
} from '@producttruth/shared-contracts';
import { apiFetch } from '@/lib/api-client';
import { AppShell } from '@/components/layout/AppShell';
import { Badge, Button, Card } from '@/components/ui/primitives';

interface JobDetail {
  id: string;
  productId: string | null;
  productName: string | null;
  marketplace: string | null;
  externalProductId: string | null;
  canonicalUrl: string | null;
  status: JobStatus;
  progress: number;
  mode: string;
  requested_review_limit: number;
  collected_review_count: number;
  qualified_review_count: number;
  rejected_review_count: number;
  error_message: string | null;
}

const PIPELINE_STAGES: JobStatus[] = [
  'QUEUED',
  'VALIDATING',
  'SCRAPING',
  'INGESTING',
  'NORMALIZING',
  'DEDUPLICATING',
  'ANALYZING',
  'SCORING',
  'COMPLETED',
];

const STAGE_DESCRIPTIONS: Record<string, string> = {
  QUEUED: 'Waiting for background worker slot.',
  VALIDATING: 'Validating marketplace URL, product identity, and quotas.',
  SCRAPING:
    'Collecting marketplace product metadata and verified review pages with local Chromium.',
  INGESTING: 'Persisting immutable raw review dataset snapshots.',
  NORMALIZING: 'Normalizing review ratings, timestamps, and metadata.',
  DEDUPLICATING: 'Computing duplicate and suspicious review pattern checks.',
  ANALYZING: 'Extracting sentiment, aspects, and evidence-backed summaries.',
  SCORING: 'Computing deterministic Truth Score v1.0.0 metrics.',
  COMPLETED: 'Verified ProductTruth report ready.',
};

export default function JobProgressPage() {
  const params = useParams<{ jobId: string }>()!;
  const router = useRouter();
  const jobId = params.jobId;
  const [job, setJob] = useState<JobDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [retrying, setRetrying] = useState(false);

  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout> | null = null;

    async function poll() {
      try {
        const res = await apiFetch<JobDetail>(`/jobs/${jobId}`);
        if (!active) return;
        setJob(res);
        if (!TERMINAL_JOB_STATUSES.has(res.status)) {
          timer = setTimeout(() => void poll(), 1000);
        }
      } catch (err) {
        if (!active) return;
        setError(err instanceof Error ? err.message : 'Unable to fetch job status');
      }
    }

    void poll();
    return () => {
      active = false;
      if (timer) clearTimeout(timer);
    };
  }, [jobId]);

  async function handleCancel() {
    await apiFetch(`/jobs/${jobId}/cancel`, { method: 'POST' });
    const updated = await apiFetch<JobDetail>(`/jobs/${jobId}`);
    setJob(updated);
  }

  async function handleRetry() {
    if (!job?.canonicalUrl) return;
    setRetrying(true);
    setError(null);
    try {
      const result = await apiFetch<{ jobId: string }>('/analyze', {
        method: 'POST',
        body: JSON.stringify({
          url: job.canonicalUrl,
          mode: job.mode,
          reviewLimit: job.requested_review_limit,
          idempotencyKey: crypto.randomUUID(),
        }),
      });
      router.push(`/analysis/${result.jobId}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not retry this analysis.');
    } finally {
      setRetrying(false);
    }
  }

  const currentIdx = job ? PIPELINE_STAGES.indexOf(job.status) : 0;

  return (
    <AppShell>
      <div className="mx-auto max-w-3xl space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <p className="text-xs font-mono text-slate-500">Job ID: {jobId}</p>
            <h1 className="text-2xl font-bold">
              {job?.productName ?? 'Analysis Pipeline Progress'}
            </h1>
          </div>
          {job && (
            <Badge
              tone={
                job.status === 'COMPLETED'
                  ? 'success'
                  : job.status === 'FAILED' || job.status === 'CANCELLED'
                    ? 'danger'
                    : 'info'
              }
            >
              {job.status}
            </Badge>
          )}
        </div>

        {error && <Card className="border-red-300 bg-red-50 text-sm text-red-700">{error}</Card>}

        {job && (
          <Card className="space-y-6">
            <div className="space-y-2">
              <div className="flex justify-between text-sm font-medium">
                <span>Pipeline Progress</span>
                <span>{job.progress}%</span>
              </div>
              <p className="text-xs text-slate-500">
                {STAGE_DESCRIPTIONS[job.status] ?? 'Executing pipeline stage...'}
              </p>
              <div className="h-3 w-full overflow-hidden rounded-full bg-slate-200 dark:bg-slate-800">
                <div
                  className="h-full rounded-full bg-sky-600 transition-all"
                  style={{ width: `${job.progress}%` }}
                />
              </div>
            </div>

            <div className="grid grid-cols-3 gap-4 rounded-lg bg-slate-50 p-4 text-center dark:bg-slate-800/60">
              <div>
                <div className="text-2xl font-bold">{job.collected_review_count}</div>
                <div className="text-xs text-slate-500">Collected</div>
              </div>
              <div>
                <div className="text-2xl font-bold text-emerald-600">
                  {job.qualified_review_count}
                </div>
                <div className="text-xs text-slate-500">Qualified</div>
              </div>
              <div>
                <div className="text-2xl font-bold text-red-600">{job.rejected_review_count}</div>
                <div className="text-xs text-slate-500">Rejected</div>
              </div>
            </div>

            <div className="grid gap-2 sm:grid-cols-3">
              {PIPELINE_STAGES.map((stage, idx) => {
                const done = job.status === 'COMPLETED' || (currentIdx >= 0 && idx < currentIdx);
                const activeStage = job.status === stage && !TERMINAL_JOB_STATUSES.has(job.status);
                return (
                  <div
                    key={stage}
                    className="flex items-center gap-2 rounded-lg border border-slate-200 px-3 py-2 text-xs dark:border-slate-800"
                  >
                    {done ? (
                      <CheckCircle2 className="h-4 w-4 text-emerald-600" />
                    ) : activeStage ? (
                      <Loader2 className="h-4 w-4 animate-spin text-sky-600" />
                    ) : job.status === 'FAILED' ? (
                      <XCircle className="h-4 w-4 text-red-500" />
                    ) : (
                      <span className="h-2.5 w-2.5 rounded-full bg-slate-300 dark:bg-slate-700" />
                    )}
                    <span className={done || activeStage ? 'font-semibold' : 'text-slate-400'}>
                      {stage}
                    </span>
                  </div>
                );
              })}
            </div>

            {job.error_message && (
              <div className="rounded-lg bg-red-50 p-3 text-sm text-red-700 dark:bg-red-950/40 dark:text-red-300">
                {job.error_message}
              </div>
            )}

            <div className="flex flex-wrap gap-3">
              {job.status === 'FAILED' && (
                <>
                  <Button disabled={retrying} onClick={handleRetry}>
                    {retrying ? 'Retrying…' : job.mode === 'sample' ? 'Retry Sample' : 'Retry Live'}
                  </Button>
                  {job.mode !== 'sample' && (
                    <Link
                      href={`/analyze?sample=${job.marketplace === 'flipkart' ? 'flipkart-demo' : 'amazon-demo'}`}
                    >
                      <Button variant="outline">Try a labeled sample instead</Button>
                    </Link>
                  )}
                </>
              )}
              {!TERMINAL_JOB_STATUSES.has(job.status) && (
                <Button variant="danger" size="sm" onClick={handleCancel}>
                  Cancel Job
                </Button>
              )}
              {(job.status === 'COMPLETED' || job.status === 'PARTIAL') && job.productId && (
                <Link href={`/products/${job.productId}`}>
                  <Button>View ProductTruth Report</Button>
                </Link>
              )}
              <span className="sr-only">Supported stages: {JOB_STATUSES.join(', ')}</span>
            </div>
          </Card>
        )}
      </div>
    </AppShell>
  );
}
