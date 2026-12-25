'use client';

import React, { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { apiFetch } from '@/lib/api-client';
import { AppShell } from '@/components/layout/AppShell';
import { Badge, Button, Card, Input } from '@/components/ui/primitives';

interface ResolvedInfo {
  marketplace: string;
  countryCode: string;
  externalProductId: string;
  canonicalUrl: string;
}

export default function AnalyzePage() {
  const router = useRouter();
  const [url, setUrl] = useState('https://www.amazon.in/dp/B09XS7JWHH');
  const [mode, setMode] = useState<'sample' | 'standard'>('sample');
  const [reviewLimit, setReviewLimit] = useState(22);
  const [resolved, setResolved] = useState<ResolvedInfo | null>(null);
  const [resolveError, setResolveError] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [live, setLive] = useState<boolean | null>(null);
  useEffect(() => {
    apiFetch<{
      stagehandConfigured: boolean;
      browserConfigured?: boolean;
      apifyConfigured?: boolean;
    }>('/health')
      .then((r) =>
        setLive(
          Boolean(r.apifyConfigured) || r.stagehandConfigured || Boolean(r.browserConfigured),
        ),
      )
      .catch(() => setLive(false));
  }, []);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (typeof window !== 'undefined') {
      const paramUrl = new URLSearchParams(window.location.search).get('url');
      if (paramUrl) {
        setUrl(paramUrl);
        setMode('standard');
        setReviewLimit(20);
      }
    }
  }, []);

  useEffect(() => {
    setResolved(null);
    setResolveError(null);
    let active = true;
    const timer = setTimeout(() => {
      if (!url.trim()) return;
      apiFetch<ResolvedInfo>('/marketplaces/resolve', {
        method: 'POST',
        body: JSON.stringify({ url }),
      })
        .then((res) => {
          if (!active) return;
          setResolved(res);
          setResolveError(null);
        })
        .catch((err) => {
          if (!active) return;
          setResolved(null);
          setResolveError(err instanceof Error ? err.message : 'Invalid marketplace URL');
        });
    }, 300);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [url]);

  async function handleStart(e: React.FormEvent) {
    e.preventDefault();
    setSubmitError(null);
    setSubmitting(true);
    try {
      const res = await apiFetch<{ jobId: string }>('/analyze', {
        method: 'POST',
        body: JSON.stringify({ url, mode, reviewLimit }),
      });
      router.push(`/analysis/${res.jobId}`);
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : 'Failed to start analysis');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <AppShell>
      <div className="mx-auto max-w-2xl space-y-6">
        <div>
          <h1 className="text-2xl font-bold">Analyze a Marketplace Product</h1>
          <p className="text-sm text-slate-500">
            Enter an Amazon or Flipkart product URL. URLs are strictly validated against supported
            marketplaces before collection.
          </p>
        </div>

        <Card>
          <form onSubmit={handleStart} className="space-y-5">
            <div className="space-y-1.5">
              <label htmlFor="product-url" className="text-sm font-medium">
                Product URL
              </label>
              <Input
                id="product-url"
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                placeholder="https://www.amazon.in/dp/B09XS7JWHH"
                required
              />
              {resolved && (
                <div className="flex flex-wrap items-center gap-2 pt-1 text-xs">
                  <Badge tone="success">{resolved.marketplace.toUpperCase()}</Badge>
                  <Badge tone="info">Country: {resolved.countryCode}</Badge>
                  <Badge tone="neutral">Product ID: {resolved.externalProductId}</Badge>
                </div>
              )}
              {resolveError && <p className="text-xs text-red-600">{resolveError}</p>}
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <label htmlFor="analysis-mode" className="text-sm font-medium">
                  Analysis Mode
                </label>
                <select
                  id="analysis-mode"
                  value={mode}
                  onChange={(e) => setMode(e.target.value as 'sample' | 'standard')}
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
                >
                  <option value="sample">Sample Mode (Labeled Fixtures — No Live Browser)</option>
                  <option value="standard">Live Collection (Apify / Browser)</option>
                </select>
              </div>

              <div className="space-y-1.5">
                <label htmlFor="review-limit" className="text-sm font-medium">
                  Review Collection Limit
                </label>
                <select
                  id="review-limit"
                  value={reviewLimit}
                  onChange={(e) => setReviewLimit(Number(e.target.value))}
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
                >
                  <option value={10}>10 reviews</option>
                  <option value={20}>20 reviews</option>
                  <option value={22}>22 reviews</option>
                  <option value={50}>50 reviews</option>
                  <option value={100}>100 reviews</option>
                  <option value={200}>200 reviews</option>
                  <option value={500}>500 reviews</option>
                  <option value={1000}>1000 reviews</option>
                </select>
                <p className="text-xs text-slate-500">
                  No free-tier review cap. Higher limits take longer to collect and analyze.
                </p>
              </div>
            </div>

            <div className="flex flex-wrap gap-2 text-xs text-slate-500">
              <span>Quick presets:</span>
              <button
                type="button"
                className="text-sky-600 hover:underline"
                onClick={() => {
                  setMode('sample');
                  setReviewLimit(22);
                  setUrl('https://www.amazon.in/dp/B09XS7JWHH');
                }}
              >
                Amazon Sample (Headphones)
              </button>
              <span>•</span>
              <button
                type="button"
                className="text-sky-600 hover:underline"
                onClick={() => {
                  setMode('sample');
                  setReviewLimit(22);
                  setUrl(
                    'https://www.flipkart.com/sample-phone/p/itm6ac6485515ae4?pid=MOBGTAGPTB3VS24W',
                  );
                }}
              >
                Flipkart Sample (5G Phone)
              </button>
            </div>

            {mode === 'standard' && live === false && (
              <p role="status" className="rounded-xl bg-amber-50 p-4 text-sm text-amber-900">
                Live collection is not configured on this server. Choose a sample above to explore a
                report using demonstration reviews instead.
              </p>
            )}
            {mode === 'sample' && (
              <p className="text-sm text-slate-500">
                Sample mode uses synthetic reviews for headphones or a phone, not live reviews from
                the link.
              </p>
            )}
            {submitError && (
              <div className="rounded-lg bg-red-50 p-3 text-xs text-red-700 dark:bg-red-950/40 dark:text-red-300">
                {submitError}
              </div>
            )}

            <Button
              type="submit"
              className="w-full"
              disabled={submitting || !resolved || (mode === 'standard' && !live)}
            >
              {submitting ? 'Starting Pipeline...' : 'Start EMPIRIC Analysis'}
            </Button>
          </form>
        </Card>
      </div>
    </AppShell>
  );
}
