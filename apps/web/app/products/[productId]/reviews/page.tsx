'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { apiFetch } from '@/lib/api-client';
import { AppShell } from '@/components/layout/AppShell';
import { Badge, Button, Card, Input } from '@/components/ui/primitives';

interface EnrichedReview {
  source: {
    id: string;
    sourceReviewId: string | null;
    rating: number | null;
    ratingScale: number | null;
    title: string | null;
    text: string | null;
    reviewDate: string | null;
    verifiedPurchase: boolean | null;
    helpfulVotes: number | null;
    variant: string | null;
    isSample: boolean;
  };
  classification: {
    qualityClassification: string;
    qualityScore: number | null;
    qualityReasons: string[];
    sentimentLabel: string;
    sentimentConfidence: number | null;
    model: string | null;
    aspects: Array<{ aspect: string; sentiment: string; evidenceSnippet: string }>;
  };
}

export default function ProductReviewsPage() {
  const params = useParams<{ productId: string }>()!;
  const [search, setSearch] = useState('');
  const [reviewId, setReviewId] = useState('');
  const [sentiment, setSentiment] = useState('');
  const [rating, setRating] = useState('');
  const [sort, setSort] = useState('date_desc');
  const [verifiedOnly, setVerifiedOnly] = useState(false);
  const [page, setPage] = useState(1);
  const [items, setItems] = useState<EnrichedReview[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [retry, setRetry] = useState(0);
  const [totalPages, setTotalPages] = useState(1);

  useEffect(() => {
    const citedReviewId = new URLSearchParams(window.location.search).get('reviewId');
    if (citedReviewId) setReviewId(citedReviewId);
  }, []);

  useEffect(() => {
    const qs = new URLSearchParams();
    if (reviewId) qs.set('reviewId', reviewId);
    if (search) qs.set('search', search);
    if (sentiment) qs.set('sentiment', sentiment);
    if (rating) qs.set('rating', rating);
    if (verifiedOnly) qs.set('verifiedOnly', 'true');
    qs.set('sort', sort);
    qs.set('page', String(page));

    const controller = new AbortController();
    setLoading(true);
    setError(false);
    setItems([]);
    const timer = setTimeout(
      () =>
        apiFetch<{ items: EnrichedReview[]; totalPages: number }>(
          `/products/${params.productId}/reviews?${qs.toString()}`,
          { signal: controller.signal },
        )
          .then((res) => {
            if (controller.signal.aborted) return;
            setItems(res.items);
            setTotalPages(Math.max(1, res.totalPages));
          })
          .catch(() => {
            if (!controller.signal.aborted) setError(true);
          })
          .finally(() => {
            if (!controller.signal.aborted) setLoading(false);
          }),
      search ? 250 : 0,
    );
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [params.productId, reviewId, search, sentiment, rating, sort, verifiedOnly, page, retry]);

  return (
    <AppShell>
      <div className="space-y-6">
        <div className="flex items-center justify-between">
          <div>
            <h1 className="text-2xl font-bold">Review Evidence Explorer</h1>
            <p className="text-xs text-slate-500">
              Original marketplace fields are visually separated from AI &amp; deterministic model
              classifications.
            </p>
          </div>
          <Link href={`/products/${params.productId}`}>
            <Button variant="outline" size="sm">
              Back to Report
            </Button>
          </Link>
        </div>

        <Card className="grid gap-3 md:grid-cols-5">
          <Input
            aria-label="Review search"
            value={search}
            onChange={(e) => {
              setPage(1);
              setSearch(e.target.value);
            }}
            placeholder="Search review text..."
          />
          <select
            aria-label="Review sentiment"
            value={sentiment}
            onChange={(e) => {
              setPage(1);
              setSentiment(e.target.value);
            }}
            className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
          >
            <option value="">All Sentiments</option>
            <option value="POSITIVE">Positive</option>
            <option value="NEGATIVE">Negative</option>
            <option value="MIXED">Mixed</option>
            <option value="NEUTRAL">Neutral</option>
          </select>
          <select
            aria-label="Review rating"
            value={rating}
            onChange={(e) => {
              setPage(1);
              setRating(e.target.value);
            }}
            className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
          >
            <option value="">All Ratings</option>
            {[5, 4, 3, 2, 1].map((r) => (
              <option key={r} value={String(r)}>
                {r} Stars
              </option>
            ))}
          </select>
          <select
            aria-label="Review sort"
            value={sort}
            onChange={(e) => {
              setPage(1);
              setSort(e.target.value);
            }}
            className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
          >
            <option value="date_desc">Newest First</option>
            <option value="rating_desc">Highest Rating</option>
            <option value="rating_asc">Lowest Rating</option>
            <option value="helpful_desc">Most Helpful</option>
          </select>
          <label className="flex items-center gap-2 text-xs">
            <input
              type="checkbox"
              checked={verifiedOnly}
              onChange={(e) => {
                setPage(1);
                setVerifiedOnly(e.target.checked);
              }}
            />
            Verified purchase flag
          </label>
        </Card>

        <div className="space-y-3">
          {loading ? (
            <p role="status">Loading reviews…</p>
          ) : error ? (
            <Card role="alert">
              Reviews could not be loaded.{' '}
              <button className="underline" onClick={() => setRetry((r) => r + 1)}>
                Retry
              </button>
            </Card>
          ) : !items.length ? (
            <p role="status">No reviews match these filters.</p>
          ) : null}
          {(reviewId || search || verifiedOnly || rating || sentiment || sort !== 'date_desc') && (
            <Button
              variant="outline"
              onClick={() => {
                setPage(1);
                setReviewId('');
                setSearch('');
                setVerifiedOnly(false);
                setRating('');
                setSentiment('');
                setSort('date_desc');
              }}
            >
              Reset filters
            </Button>
          )}
          {items.map((item) => (
            <Card key={item.source.id} className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge tone="neutral">
                    Marketplace Field: {item.source.rating ?? '?'}/{item.source.ratingScale ?? 5}★
                  </Badge>
                  {item.source.verifiedPurchase && (
                    <Badge tone="info">Marketplace Flag: Verified Purchase</Badge>
                  )}
                  {item.source.isSample && <Badge tone="warning">Sample Fixture</Badge>}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <Badge
                    tone={
                      item.classification.sentimentLabel === 'POSITIVE'
                        ? 'success'
                        : item.classification.sentimentLabel === 'NEGATIVE'
                          ? 'danger'
                          : 'warning'
                    }
                  >
                    Model Sentiment: {item.classification.sentimentLabel}
                  </Badge>
                  <Badge tone="neutral">Quality: {item.classification.qualityClassification}</Badge>
                </div>
              </div>
              {item.source.title && <h3 className="font-semibold">{item.source.title}</h3>}
              <p className="text-sm text-slate-700 dark:text-slate-300">{item.source.text}</p>
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
                <span>
                  ID: {item.source.sourceReviewId ?? item.source.id.slice(0, 8)} • Date:{' '}
                  {item.source.reviewDate ? item.source.reviewDate.slice(0, 10) : 'Unknown'}
                </span>
                {item.classification.aspects.length > 0 && (
                  <span>
                    Aspects:{' '}
                    {item.classification.aspects
                      .map((a) => `${a.aspect}(${a.sentiment})`)
                      .join(', ')}
                  </span>
                )}
              </div>
            </Card>
          ))}
        </div>

        <div className="flex items-center justify-center gap-3">
          <Button
            variant="outline"
            size="sm"
            disabled={page <= 1}
            onClick={() => setPage((p) => p - 1)}
          >
            Previous
          </Button>
          <span className="text-xs text-slate-500">
            Page {page} of {totalPages}
          </span>
          <Button
            variant="outline"
            size="sm"
            disabled={page >= totalPages}
            onClick={() => setPage((p) => p + 1)}
          >
            Next
          </Button>
        </div>
      </div>
    </AppShell>
  );
}
