'use client';

import React, { useEffect, useRef, useState } from 'react';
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

const SAMPLE_PRESETS = [
  {
    key: 'amazon-demo',
    marketplace: 'amazon',
    productExternalId: 'B09XS7JWHH',
    url: 'https://www.amazon.in/dp/B09XS7JWHH',
    label: 'Amazon Sample (Headphones)',
    reviewLimit: 22,
  },
  {
    key: 'flipkart-demo',
    marketplace: 'flipkart',
    productExternalId: 'MOBGTAGPTB3VS24W',
    url: 'https://www.flipkart.com/sample-phone/p/itm6ac6485515ae4?pid=MOBGTAGPTB3VS24W',
    label: 'Flipkart Sample (5G Phone)',
    reviewLimit: 20,
  },
] as const;

export default function AnalyzePage() {
  const router = useRouter();
  const [url, setUrl] = useState('');
  const [mode, setMode] = useState<'sample' | 'standard'>('sample');
  const [reviewLimit, setReviewLimit] = useState(20);
  const [resolved, setResolved] = useState<ResolvedInfo | null>(null);
  const [resolveError, setResolveError] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [live, setLive] = useState<boolean | null>(null);
  const [browserMessage, setBrowserMessage] = useState<string | null>(null);
  const modeSelectedByUser = useRef(false);
  useEffect(() => {
    let active = true;
    apiFetch<{ liveAvailable: boolean; message: string }>('/health/browser')
      .then((result) => {
        if (!active) return;
        setLive(result.liveAvailable);
        setBrowserMessage(result.message);
        if (!modeSelectedByUser.current) setMode(result.liveAvailable ? 'standard' : 'sample');
      })
      .catch(() => {
        if (!active) return;
        setLive(false);
        setBrowserMessage('Live Chromium could not be checked. Choose a labeled sample or retry later.');
        if (!modeSelectedByUser.current) setMode('sample');
      });
    return () => {
      active = false;
    };
  }, []);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (typeof window !== 'undefined') {
      const params = new URLSearchParams(window.location.search);
      const sampleKey = params.get('sample');
      const samplePreset = SAMPLE_PRESETS.find((sample) => sample.key === sampleKey);
      if (samplePreset) {
        modeSelectedByUser.current = true;
        setUrl(samplePreset.url);
        setMode('sample');
        setReviewLimit(samplePreset.reviewLimit);
        return;
      }

      const paramUrl = params.get('url');
      if (paramUrl) {
        modeSelectedByUser.current = true;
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

  const isSupportedSample =
    resolved !== null &&
    SAMPLE_PRESETS.some(
      (sample) =>
        sample.marketplace === resolved.marketplace &&
        resolved.countryCode === 'IN' &&
        sample.productExternalId === resolved.externalProductId,
    );

  async function handleStart(e: React.FormEvent) {
    e.preventDefault();
    setSubmitError(null);
    if (mode === 'sample' && !isSupportedSample) {
      setSubmitError('Choose a labeled sample preset before starting Sample Mode.');
      return;
    }
    if (mode === 'standard' && live !== true) {
      setSubmitError(browserMessage ?? 'Live Chromium is unavailable. Choose a labeled sample.');
      return;
    }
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
                  onChange={(e) => {
                    modeSelectedByUser.current = true;
                    const m = e.target.value as 'sample' | 'standard';
                    setMode(m);
                    if (m === 'standard' && reviewLimit > 20) setReviewLimit(20);
                  }}
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
                >
                  <option value="sample">Sample Mode (Labeled Demo Reviews)</option>
                  <option value="standard">Live Mode (Local Chromium, quota protected)</option>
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
                  <option value={10}>10 reviews (Preliminary threshold)</option>
                  <option value={20}>20 reviews (Free tier cap)</option>
                  {mode !== 'standard' && <option value={22}>22 reviews (Full sample)</option>}
                  {mode !== 'standard' && <option value={50}>50 reviews</option>}
                </select>
              </div>
            </div>

            <div className="flex flex-wrap gap-2 text-xs text-slate-500">
              <span>Quick presets:</span>
              <button
                type="button"
                className="text-sky-600 hover:underline"
                onClick={() => {
                  modeSelectedByUser.current = true;
                  setMode('sample');
                  setReviewLimit(SAMPLE_PRESETS[0].reviewLimit);
                  setUrl(SAMPLE_PRESETS[0].url);
                }}
              >
                Amazon Sample (Headphones)
              </button>
              <span>•</span>
              <button
                type="button"
                className="text-sky-600 hover:underline"
                onClick={() => {
                  modeSelectedByUser.current = true;
                  setMode('sample');
                  setReviewLimit(SAMPLE_PRESETS[1].reviewLimit);
                  setUrl(SAMPLE_PRESETS[1].url);
                }}
              >
                Flipkart Sample (5G Phone)
              </button>
            </div>

            {mode === 'standard' && live !== true && (
              <p role="status" className="rounded-xl bg-amber-50 p-4 text-sm text-amber-900">
                {browserMessage ??
                  'Live local Chromium collection is unavailable. Choose a labeled sample to explore demonstration reviews.'}
              </p>
            )}
            {mode === 'sample' && (
              <p className="text-sm text-slate-500">
                {isSupportedSample
                  ? 'Sample Mode uses clearly labeled synthetic demo reviews for this sample product. It does not collect reviews from the marketplace.'
                  : 'Choose one of the labeled sample presets. Sample Mode will not attach unrelated synthetic reviews to another product URL.'}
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
              disabled={
                submitting ||
                !resolved ||
                (mode === 'standard' && live !== true) ||
                (mode === 'sample' && !isSupportedSample)
              }
            >
              {submitting ? 'Starting Pipeline...' : 'Generate Product Intelligence'}
            </Button>
          </form>
        </Card>
      </div>
    </AppShell>
  );
}
