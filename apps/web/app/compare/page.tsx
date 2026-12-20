'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { apiFetch } from '@/lib/api-client';
import { AppShell } from '@/components/layout/AppShell';
import { Badge, Button, Card } from '@/components/ui/primitives';

interface ProductSummaryItem {
  id: string;
  name: string;
  category: string | null;
  latestScore: { truth_score: number | null; confidence_score: number } | null;
}

interface ComparisonResult {
  id: string;
  title: string;
  compatibility_status: string;
  compatibility_warning: string | null;
  summary: {
    confidenceGapWarning: string | null;
    recommendedProductId: string | null;
    products: Array<{
      productId: string;
      name: string;
      category: string | null;
      truthScore: number | null;
      confidenceScore: number;
      qualifiedReviewCount: number;
      recentExperienceScore: number | null;
      evidenceQualityScore: number | null;
      aspects: Array<{
        id: string;
        aspect_name: string;
        positive_count: number;
        negative_count: number;
        total_mentions: number;
        aspect_score: number;
      }>;
      topComplaints: Array<{ title: string; summary: string; reviewIds: string[] }>;
    }>;
  };
}

export default function ComparePage() {
  const [products, setProducts] = useState<ProductSummaryItem[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const [result, setResult] = useState<ComparisonResult | null>(null);
  const [saved, setSaved] = useState<ComparisonResult[]>([]);
  const [busy, setBusy] = useState(false);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    Promise.all([
      apiFetch<{ items: ProductSummaryItem[] }>('/products'),
      apiFetch<{ items: ComparisonResult[] }>('/comparisons'),
    ])
      .then(([p, c]) => {
        setProducts(p.items);
        setSaved(c.items);
        setReady(true);
      })
      .catch(() => setError('Could not load comparisons. Please refresh.'));
  }, []);

  function toggle(id: string) {
    setResult(null);
    setSelected((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  }

  async function runCompare() {
    setBusy(true);
    setError(null);
    try {
      const res = await apiFetch<ComparisonResult>('/compare', {
        method: 'POST',
        body: JSON.stringify({ productIds: selected }),
      });
      setResult(res);
      setSaved((prev) => [res, ...prev]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Comparison failed');
    } finally {
      setBusy(false);
    }
  }
  async function remove(id: string) {
    if (!confirm('Delete this comparison?')) return;
    setBusy(true);
    try {
      await apiFetch(`/comparisons/${id}`, { method: 'DELETE' });
      setSaved((prev) => prev.filter((item) => item.id !== id));
      if (result?.id === id) setResult(null);
    } catch {
      setError('Could not delete comparison.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <AppShell>
      <div className="space-y-6">
        <div>
          <h1 className="text-2xl font-bold">Product Comparison Engine</h1>
          <p className="text-sm text-slate-500">
            Select two to five analyzed products. Compatibility and confidence gaps are checked
            automatically.
          </p>
        </div>

        <Card className="space-y-4">
          <h2 className="text-sm font-semibold">Select Products ({selected.length} selected)</h2>
          {ready && products.length < 2 && (
            <Link className="block text-sm underline" href="/analyze">
              Analyze another product to compare scores
            </Link>
          )}
          <div className="grid gap-2 sm:grid-cols-2">
            {products.map((p) => (
              <label
                key={p.id}
                className="flex cursor-pointer items-center justify-between rounded-lg border border-slate-200 p-3 text-sm dark:border-slate-800"
              >
                <span className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    disabled={busy || (!selected.includes(p.id) && selected.length >= 5)}
                    checked={selected.includes(p.id)}
                    onChange={() => toggle(p.id)}
                  />
                  {p.name}
                </span>
                <Badge tone="info">Score: {p.latestScore?.truth_score ?? 'N/A'}</Badge>
              </label>
            ))}
          </div>
          {error && <p className="text-xs text-red-600">{error}</p>}
          <Button disabled={busy || selected.length < 2} onClick={runCompare}>
            Compare Selected Products
          </Button>
        </Card>

        {result && (
          <div className="space-y-4">
            {result.compatibility_warning && (
              <Card className="border-amber-300 bg-amber-50 text-sm text-amber-900">
                Compatibility Warning ({result.compatibility_status}):{' '}
                {result.compatibility_warning}
              </Card>
            )}
            {result.summary.confidenceGapWarning && (
              <Card className="border-sky-300 bg-sky-50 text-sm text-sky-900">
                {result.summary.confidenceGapWarning}
              </Card>
            )}
            <div className="grid gap-4 md:grid-cols-2">
              {result.summary.products.map((p) => (
                <Card key={p.productId} className="space-y-3">
                  <div className="flex items-center justify-between">
                    <h3 className="font-semibold">
                      <Link className="hover:underline" href={`/products/${p.productId}`}>
                        {p.name}
                      </Link>
                    </h3>
                    {result.summary.recommendedProductId === p.productId && (
                      <Badge tone="success">Strongest Evidence Fit</Badge>
                    )}
                  </div>
                  <div className="grid grid-cols-2 gap-2 text-xs">
                    <div>Truth Score: {p.truthScore ?? 'Ineligible'}</div>
                    <div>Confidence: {p.confidenceScore}%</div>
                    <div>Qualified Reviews: {p.qualifiedReviewCount}</div>
                    <div>Recent Score: {p.recentExperienceScore ?? 'Unavailable'}</div>
                  </div>
                  {p.topComplaints.length > 0 && (
                    <div className="space-y-1 text-xs text-slate-600 dark:text-slate-400">
                      <div className="font-semibold">Top Complaints:</div>
                      {p.topComplaints.map((c, idx) => (
                        <div key={idx}>
                          <div>• {c.title}</div>
                          {c.reviewIds[0] && (
                            <Link
                              className="ml-3 text-sky-700 hover:underline dark:text-sky-300"
                              href={`/products/${p.productId}/reviews?reviewId=${encodeURIComponent(c.reviewIds[0])}`}
                            >
                              Inspect evidence
                            </Link>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                  {p.aspects.length > 0 && (
                    <div className="space-y-2 border-t border-slate-200 pt-3 text-xs dark:border-slate-800">
                      <div className="font-semibold">Feature sentiment breakdown:</div>
                      {p.aspects.slice(0, 5).map((aspect) => (
                        <div key={aspect.id} className="flex items-center justify-between gap-2">
                          <span className="capitalize">
                            {aspect.aspect_name.replace(/_/g, ' ')}
                          </span>
                          <span className="text-right text-slate-500">
                            {aspect.aspect_score}/100 · {aspect.positive_count} positive /{' '}
                            {aspect.negative_count} negative of {aspect.total_mentions}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </Card>
              ))}
            </div>
          </div>
        )}
        {!!saved.length && (
          <Card className="space-y-4">
            <h2 className="text-lg font-semibold">Saved comparisons</h2>
            {saved.map((item) => (
              <div key={item.id} className="flex items-center justify-between gap-4 text-sm">
                <button
                  className="text-left hover:underline"
                  disabled={busy}
                  onClick={() => {
                    setResult(item);
                    setSelected(item.summary.products.map((p) => p.productId));
                    window.scrollTo(0, 0);
                  }}
                >
                  {item.title}
                </button>
                <Button variant="outline" size="sm" disabled={busy} onClick={() => remove(item.id)}>
                  Delete
                </Button>
              </div>
            ))}
          </Card>
        )}
      </div>
    </AppShell>
  );
}
