'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { apiFetch } from '@/lib/api-client';
import { AppShell } from '@/components/layout/AppShell';
import { Badge, Button, Card, Input, Skeleton } from '@/components/ui/primitives';

interface DashboardData {
  products: Array<{
    id: string;
    name: string;
    isSaved: boolean;
    latestScore: {
      truth_score: number | null;
      confidence_score: number;
      eligibility: string;
    } | null;
    latestAnalysis: {
      reviewCount: number;
      positiveReviewCount: number;
      negativeReviewCount: number;
      painPoints: Array<{
        title: string;
        summary: string;
        citationCount: number;
        reviewId: string | null;
      }>;
    } | null;
  }>;
  jobs: Array<{
    id: string;
    productId: string | null;
    productName: string | null;
    marketplace: string | null;
    status: string;
    progress: number;
    error_message: string | null;
    created_at: string;
  }>;
  quota: {
    policy: { productsPerDay: number; dailyReviews: number; reviewsPerProduct: number };
    usageToday: {
      productsScrapedToday: number;
      reviewsScrapedToday: number;
      activeConcurrentJobs: number;
    };
  } | null;
}

export default function DashboardPage() {
  const [data, setData] = useState<DashboardData | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [query, setQuery] = useState('');
  const [sort, setSort] = useState('recent');
  const [savedOnly, setSavedOnly] = useState(false);
  const [reload, setReload] = useState(0);
  const results =
    data?.products.filter(
      (product) =>
        (!savedOnly || product.isSaved) &&
        product.name.toLowerCase().includes(query.trim().toLowerCase()),
    ) ?? [];
  if (sort === 'score')
    results.sort((a, b) => (b.latestScore?.truth_score ?? -1) - (a.latestScore?.truth_score ?? -1));
  if (sort === 'name') results.sort((a, b) => a.name.localeCompare(b.name));
  useEffect(() => {
    let active = true;
    setError(null);
    Promise.all([
      apiFetch<{ items: DashboardData['products'] }>('/products'),
      apiFetch<{ items: DashboardData['jobs'] }>('/jobs'),
      apiFetch<DashboardData['quota']>('/data-lab/quota'),
    ])
      .then(([p, j, q]) => {
        if (active) setData({ products: p.items, jobs: j.items, quota: q });
      })
      .catch(
        (err) =>
          active && setError(err instanceof Error ? err.message : 'Failed to load dashboard'),
      );
    return () => {
      active = false;
    };
  }, [reload]);
  useEffect(() => {
    if (
      error ||
      !data?.jobs.some((j) => !['FAILED', 'COMPLETED', 'CANCELLED', 'PARTIAL'].includes(j.status))
    )
      return;
    const timer = setTimeout(() => setReload((n) => n + 1), 5000);
    return () => clearTimeout(timer);
  }, [data, error]);

  const reviewCount =
    data?.products.reduce((sum, product) => sum + (product.latestAnalysis?.reviewCount ?? 0), 0) ??
    0;
  const positiveReviewCount =
    data?.products.reduce(
      (sum, product) => sum + (product.latestAnalysis?.positiveReviewCount ?? 0),
      0,
    ) ?? 0;
  const positiveSentimentPercent = reviewCount
    ? Math.round((positiveReviewCount / reviewCount) * 100)
    : null;
  const majorPainPoints =
    data?.products
      .flatMap((product) =>
        (product.latestAnalysis?.painPoints ?? []).map((painPoint) => ({
          ...painPoint,
          productId: product.id,
          productName: product.name,
        })),
      )
      .sort((a, b) => b.citationCount - a.citationCount)
      .slice(0, 4) ?? [];

  return (
    <AppShell>
      <div className="space-y-6">
        <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
          <div>
            <h1 className="text-2xl font-bold">Intelligence Dashboard</h1>
            <p className="text-sm text-slate-500">
              Analyzed products, live pipeline jobs, saved items, and Data Lab quotas
            </p>
          </div>
          <Link href="/analyze">
            <Button>New Product Analysis</Button>
          </Link>
        </div>

        {error && (
          <Card className="border-red-300 bg-red-50 text-sm text-red-700">
            {error}{' '}
            <button className="underline" onClick={() => setReload((prev) => prev + 1)}>
              Retry
            </button>
          </Card>
        )}

        {error ? null : !data ? (
          <div className="grid gap-4 md:grid-cols-4">
            <Skeleton className="h-28" />
            <Skeleton className="h-28" />
            <Skeleton className="h-28" />
            <Skeleton className="h-28" />
          </div>
        ) : (
          <>
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-6">
              <Card>
                <div className="text-xs text-slate-500">Analyzed Products</div>
                <div className="mt-1 text-3xl font-bold">{data.products.length}</div>
              </Card>
              <Card>
                <div className="text-xs text-slate-500">Reviews Analyzed</div>
                <div className="mt-1 text-3xl font-bold">{reviewCount}</div>
              </Card>
              <Card>
                <div className="text-xs text-slate-500">Positive Sentiment</div>
                <div className="mt-1 text-3xl font-bold">
                  {positiveSentimentPercent === null ? '—' : `${positiveSentimentPercent}%`}
                </div>
                <div className="text-xs text-slate-500">
                  {positiveSentimentPercent === null
                    ? 'No classified reviews'
                    : `${positiveReviewCount} of ${reviewCount} latest-analysis reviews`}
                </div>
              </Card>
              <Card>
                <div className="text-xs text-slate-500">Saved Products</div>
                <div className="mt-1 text-3xl font-bold">
                  {data.products.filter((p) => p.isSaved).length}
                </div>
              </Card>
              <Card>
                <div className="text-xs text-slate-500">Active / Total Jobs</div>
                <div className="mt-1 text-3xl font-bold">
                  {
                    data.jobs.filter(
                      (j) => !['COMPLETED', 'PARTIAL', 'FAILED', 'CANCELLED'].includes(j.status),
                    ).length
                  }{' '}
                  / {data.jobs.length}
                </div>
              </Card>
              <Card>
                <div className="text-xs text-slate-500">Daily Live Quota Used</div>
                <div className="mt-1 text-3xl font-bold">
                  {data.quota?.usageToday.productsScrapedToday ?? 0} /{' '}
                  {data.quota?.policy.productsPerDay ?? 2}
                </div>
                <div className="text-xs text-slate-500">
                  {data.quota?.usageToday.reviewsScrapedToday ?? 0} /{' '}
                  {data.quota?.policy.dailyReviews ?? 40} reviews today
                </div>
              </Card>
            </div>

            <div className="grid gap-6 lg:grid-cols-3">
              <Card className="space-y-4">
                <h2 className="text-lg font-semibold">Recent Analyses &amp; Truth Scores</h2>
                {data.products.length > 0 && (
                  <div className="flex flex-wrap items-center gap-3">
                    <Input
                      type="search"
                      className="min-w-32 flex-1"
                      aria-label="Search reports"
                      placeholder="Search reports"
                      value={query}
                      onChange={(e) => setQuery(e.target.value)}
                    />
                    <select
                      aria-label="Sort reports"
                      className="rounded-lg border border-slate-300 px-2 py-2 text-sm dark:border-slate-700"
                      value={sort}
                      onChange={(e) => setSort(e.target.value)}
                    >
                      <option value="recent">Recent</option>
                      <option value="score">Highest score</option>
                      <option value="name">Name A–Z</option>
                    </select>
                    <label className="flex items-center gap-2 text-sm">
                      <input
                        type="checkbox"
                        checked={savedOnly}
                        onChange={(e) => setSavedOnly(e.target.checked)}
                      />{' '}
                      Saved only
                    </label>
                  </div>
                )}
                {data.products.length > 0 && !results.length ? (
                  <p className="text-sm text-slate-500">
                    No matching reports.{' '}
                    <button
                      className="text-blue-600"
                      onClick={() => {
                        setQuery('');
                        setSavedOnly(false);
                      }}
                    >
                      Clear filters
                    </button>
                  </p>
                ) : data.products.length === 0 ? (
                  <p className="text-sm text-slate-500">
                    No analyzed products yet. Run a sample or live analysis to generate your first
                    report.
                  </p>
                ) : (
                  <ul className="space-y-3">
                    {results.map((p) => (
                      <li
                        key={p.id}
                        className="flex items-center justify-between rounded-lg border border-slate-200 p-3 dark:border-slate-800"
                      >
                        <div>
                          <Link
                            href={`/products/${p.id}`}
                            className="font-medium hover:text-sky-600 hover:underline"
                          >
                            {p.name}
                          </Link>
                          <div className="text-xs text-slate-500">
                            Confidence: {p.latestScore?.confidence_score ?? 0}% •{' '}
                            {p.latestScore?.eligibility ?? 'PENDING'}
                          </div>
                        </div>
                        <Badge tone="info">
                          {p.latestScore?.truth_score !== null &&
                          p.latestScore?.truth_score !== undefined
                            ? `Score ${p.latestScore.truth_score}`
                            : 'Pending'}
                        </Badge>
                      </li>
                    ))}
                  </ul>
                )}
              </Card>

              <Card className="space-y-4">
                <h2 className="text-lg font-semibold">Recent Processing Jobs</h2>
                {data.jobs.length === 0 ? (
                  <p className="text-sm text-slate-500">No jobs submitted yet.</p>
                ) : (
                  <ul className="space-y-3">
                    {data.jobs.slice(0, 6).map((j) => (
                      <li
                        key={j.id}
                        className="flex items-center justify-between rounded-lg border border-slate-200 p-3 dark:border-slate-800"
                      >
                        <div>
                          <Link
                            href={`/analysis/${j.id}`}
                            className="text-sm font-medium hover:underline"
                          >
                            {j.productName ?? j.id.slice(0, 8)}
                          </Link>
                          <div className="text-xs text-slate-500">
                            {j.marketplace?.toUpperCase()} • {j.progress}%
                          </div>
                          {j.error_message && (
                            <div className="text-xs text-red-600">{j.error_message}</div>
                          )}
                        </div>
                        <Badge
                          tone={
                            j.status === 'COMPLETED'
                              ? 'success'
                              : j.status === 'FAILED'
                                ? 'danger'
                                : 'warning'
                          }
                        >
                          {j.status}
                        </Badge>
                      </li>
                    ))}
                  </ul>
                )}
              </Card>

              <Card className="space-y-4">
                <h2 className="text-lg font-semibold">Major Customer Pain Points</h2>
                {!majorPainPoints.length ? (
                  <p className="text-sm text-slate-500">
                    No recurring pain points have been identified in analyzed reviews yet.
                  </p>
                ) : (
                  <ul className="space-y-3">
                    {majorPainPoints.map((painPoint, index) => (
                      <li
                        key={`${painPoint.productId}-${index}`}
                        className="rounded-lg border border-slate-200 p-3 text-sm dark:border-slate-800"
                      >
                        <Link
                          href={`/products/${painPoint.productId}`}
                          className="font-medium hover:underline"
                        >
                          {painPoint.title}
                        </Link>
                        <p className="mt-1 text-xs text-slate-500">{painPoint.productName}</p>
                        <p className="mt-1 text-xs text-slate-600 dark:text-slate-400">
                          {painPoint.citationCount} cited reviews
                        </p>
                        {painPoint.reviewId && (
                          <Link
                            href={`/products/${painPoint.productId}/reviews?reviewId=${encodeURIComponent(painPoint.reviewId)}`}
                            className="mt-2 inline-block text-xs text-sky-700 hover:underline dark:text-sky-300"
                          >
                            Inspect evidence
                          </Link>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
              </Card>
            </div>
          </>
        )}
      </div>
    </AppShell>
  );
}
