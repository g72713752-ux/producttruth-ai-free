'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { apiFetch } from '@/lib/api-client';
import { AppShell } from '@/components/layout/AppShell';
import { Badge, Button, Card } from '@/components/ui/primitives';

export default function ProductInsightsPage() {
  const params = useParams<{ productId: string }>()!;
  const [history, setHistory] = useState<
    Array<{
      id: string;
      score_version: string;
      truth_score: number | null;
      confidence_score: number;
      qualified_review_count: number;
      recorded_at: string;
    }>
  >([]);
  const [aspects, setAspects] = useState<
    Array<{
      id: string;
      aspect_name: string;
      positive_count: number;
      negative_count: number;
      neutral_count: number;
      aspect_score: number;
    }>
  >([]);

  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    setError(null);
    Promise.all([
      apiFetch<{ items: typeof history }>(`/products/${params.productId}/score-history`),
      apiFetch<{ items: typeof aspects }>(`/products/${params.productId}/aspects`),
    ])
      .then(([h, a]) => {
        if (!active) return;
        setHistory(h.items);
        setAspects(a.items);
      })
      .catch((err) => {
        if (active) setError(err instanceof Error ? err.message : 'Unable to load aspects');
      });
    return () => {
      active = false;
    };
  }, [params.productId]);

  return (
    <AppShell>
      <div className="space-y-6">
        <div className="flex items-center justify-between">
          <h1 className="text-2xl font-bold">Aspect Metrics &amp; Historical Score Snapshots</h1>
          <Link href={`/products/${params.productId}`}>
            <Button variant="outline" size="sm">
              Back to Report
            </Button>
          </Link>
        </div>

        {error && <Card className="border-red-300 bg-red-50 text-sm text-red-700">{error}</Card>}
        <Card className="space-y-3">
          <h2 className="text-lg font-semibold">Aspect Counts</h2>
          <div className="grid gap-3 sm:grid-cols-3">
            {aspects.map((a) => (
              <div
                key={a.id}
                className="rounded-lg border border-slate-200 p-3 text-sm dark:border-slate-800"
              >
                <div className="font-semibold capitalize">{a.aspect_name.replace(/_/g, ' ')}</div>
                <div className="mt-1 text-xs text-slate-500">
                  +{a.positive_count} / -{a.negative_count} / ~{a.neutral_count} • Score{' '}
                  {a.aspect_score}
                </div>
              </div>
            ))}
          </div>
        </Card>

        <Card className="space-y-3">
          <h2 className="text-lg font-semibold">Persisted Score Snapshots</h2>
          {history.map((snap) => (
            <div
              key={snap.id}
              className="flex items-center justify-between rounded-lg border border-slate-200 p-3 text-sm dark:border-slate-800"
            >
              <div>
                <span className="font-medium">Version {snap.score_version}</span>
                <span className="ml-3 text-xs text-slate-500">
                  {snap.qualified_review_count} qualified reviews • {snap.recorded_at.slice(0, 19)}
                </span>
              </div>
              <div className="flex gap-2">
                <Badge tone="info">Score: {snap.truth_score ?? 'Ineligible'}</Badge>
                <Badge tone="neutral">Confidence: {snap.confidence_score}%</Badge>
              </div>
            </div>
          ))}
        </Card>
      </div>
    </AppShell>
  );
}
