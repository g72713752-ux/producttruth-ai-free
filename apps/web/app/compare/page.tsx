'use client';

import React, { useEffect, useState } from 'react';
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
    evidenceDepthWarning?: string | null;
    recommendedProductId: string | null;
    products: Array<{
      productId: string;
      name: string;
      category: string | null;
      truthScore: number | null;
      confidenceScore: number;
      eligibility?: string;
      qualifiedReviewCount: number;
      reviewPoolDepth?: 'deep' | 'moderate' | 'limited' | 'thin';
      recentExperienceScore: number | null;
      evidenceQualityScore: number | null;
      strengths?: Array<{ title: string; summary: string }>;
      topComplaints: Array<{ title: string; summary: string }>;
    }>;
  };
}

export default function ComparePage() {
  const [products, setProducts] = useState<ProductSummaryItem[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const [result, setResult] = useState<ComparisonResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    apiFetch<{ items: ProductSummaryItem[] }>('/products')
      .then((res) => setProducts(res.items))
      .catch((err) => setError(err instanceof Error ? err.message : 'Unable to load products'));
  }, []);

  function toggle(id: string) {
    setSelected((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  }

  async function runCompare() {
    setError(null);
    try {
      const res = await apiFetch<ComparisonResult>('/compare', {
        method: 'POST',
        body: JSON.stringify({ productIds: selected }),
      });
      setResult(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Comparison failed');
    }
  }

  return (
    <AppShell>
      <div className="space-y-6">
        <div>
          <h1 className="text-2xl font-bold">Product Comparison Engine</h1>
          <p className="text-sm text-slate-500">
            Select two or more analyzed products. Compatibility and confidence gaps are checked
            automatically.
          </p>
        </div>

        <Card className="space-y-4">
          <h2 className="text-sm font-semibold">Select Products ({selected.length} selected)</h2>
          <div className="grid gap-2 sm:grid-cols-2">
            {products.map((p) => (
              <label
                key={p.id}
                className="flex cursor-pointer items-center justify-between rounded-lg border border-slate-200 p-3 text-sm dark:border-slate-800"
              >
                <span className="flex items-center gap-2">
                  <input
                    type="checkbox"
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
          <Button disabled={selected.length < 2} onClick={runCompare}>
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
            {result.summary.evidenceDepthWarning && (
              <Card className="border-amber-300 bg-amber-50 text-sm text-amber-900">
                {result.summary.evidenceDepthWarning}
              </Card>
            )}
            <div className="grid gap-4 md:grid-cols-2">
              {result.summary.products.map((p) => (
                <Card key={p.productId} className="space-y-3">
                  <div className="flex items-center justify-between">
                    <h3 className="font-semibold">{p.name}</h3>
                    {result.summary.recommendedProductId === p.productId && (
                      <Badge tone="success">Strongest Evidence Fit</Badge>
                    )}
                  </div>
                  <div className="grid grid-cols-2 gap-2 text-xs">
                    <div>Buyer Trust Score: {p.truthScore ?? 'Ineligible'}</div>
                    <div>Confidence: {p.confidenceScore}%</div>
                    <div>
                      Qualified Reviews: {p.qualifiedReviewCount}{' '}
                      {p.reviewPoolDepth ? `(${p.reviewPoolDepth} pool)` : ''}
                    </div>
                    <div>Recent Score: {p.recentExperienceScore ?? 'Unavailable'}</div>
                  </div>
                  {p.strengths && p.strengths.length > 0 && (
                    <div className="space-y-1 text-xs text-slate-600 dark:text-slate-400">
                      <div className="font-semibold text-emerald-700 dark:text-emerald-400">
                        Strengths:
                      </div>
                      {p.strengths.slice(0, 2).map((s, idx) => (
                        <div key={idx}>• {s.title}</div>
                      ))}
                    </div>
                  )}
                  {p.topComplaints.length > 0 && (
                    <div className="space-y-1 text-xs text-slate-600 dark:text-slate-400">
                      <div className="font-semibold text-red-700 dark:text-red-400">
                        Watch-outs:
                      </div>
                      {p.topComplaints.slice(0, 2).map((c, idx) => (
                        <div key={idx}>• {c.title}</div>
                      ))}
                    </div>
                  )}
                </Card>
              ))}
            </div>
          </div>
        )}
      </div>
    </AppShell>
  );
}
