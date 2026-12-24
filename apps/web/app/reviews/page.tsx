'use client';

import React, { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Database, Search, Star } from 'lucide-react';
import { AppShell } from '@/components/layout/AppShell';
import { Badge, Button, Card, Input, Skeleton } from '@/components/ui/primitives';

interface HfReviewRecord {
  review_id: string;
  platform: string;
  product_id: string;
  product_title: string;
  rating: number | null;
  review_title: string;
  review_text: string;
  reviewer_name: string;
  verified_purchase: boolean | null;
  review_date: string;
  scraped_at: string | null;
}

interface ReviewStats {
  platform: string;
  productId: string;
  totalReviews: number;
  averageRating: number;
  ratingBreakdown: Record<'1' | '2' | '3' | '4' | '5', number>;
}

interface ReviewsResponse {
  items: HfReviewRecord[];
  page: number;
  limit: number;
  total: number;
  totalPages: number;
}

const PLATFORMS = ['amazon', 'flipkart'] as const;
const PAGE_SIZE = 10;

async function readJson<T>(response: Response): Promise<T> {
  const body = (await response.json()) as T & { message?: string; errorCode?: string };
  if (!response.ok) {
    throw new Error(body.message || body.errorCode || `Request failed (${response.status})`);
  }
  return body;
}

export default function ReviewArchivePage() {
  const [platform, setPlatform] = useState<'amazon' | 'flipkart'>('amazon');
  const [productInput, setProductInput] = useState('');
  const [productId, setProductId] = useState('');
  const [stats, setStats] = useState<ReviewStats | null>(null);
  const [items, setItems] = useState<HfReviewRecord[]>([]);
  const [total, setTotal] = useState(0);
  const [totalPages, setTotalPages] = useState(0);
  const [page, setPage] = useState(1);
  const [minRating, setMinRating] = useState('');
  const [sortBy, setSortBy] = useState('newest');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState<HfReviewRecord[] | null>(null);
  const [searching, setSearching] = useState(false);

  const loadReviews = useCallback(
    async (nextPage = page, nextMinRating = minRating, nextSortBy = sortBy) => {
      if (!productId) return;
      setLoading(true);
      setError(null);
      try {
        const qs = new URLSearchParams({
          page: String(nextPage),
          limit: String(PAGE_SIZE),
          sortBy: nextSortBy,
        });
        if (nextMinRating) qs.set('minRating', nextMinRating);
        const data = await readJson<ReviewsResponse>(
          await fetch(
            `/api/reviews/${encodeURIComponent(platform)}/${encodeURIComponent(productId)}?${qs.toString()}`,
          ),
        );
        setItems(data.items);
        setTotal(data.total);
        setTotalPages(data.totalPages);
        setPage(data.page);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Unable to load reviews.');
      } finally {
        setLoading(false);
      }
    },
    [platform, productId, page, minRating, sortBy],
  );

  useEffect(() => {
    if (!productId) return;
    let active = true;
    setSearchResults(null);
    setError(null);
    setLoading(true);
    const qs = new URLSearchParams({
      page: String(page),
      limit: String(PAGE_SIZE),
      sortBy,
    });
    if (minRating) qs.set('minRating', minRating);
    Promise.all([
      fetch(
        `/api/reviews/${encodeURIComponent(platform)}/${encodeURIComponent(productId)}?${qs.toString()}`,
      ).then((r) => readJson<ReviewsResponse>(r)),
      fetch(
        `/api/reviews/${encodeURIComponent(platform)}/${encodeURIComponent(productId)}/stats`,
      ).then((r) => readJson<ReviewStats>(r)),
    ])
      .then(([reviews, nextStats]) => {
        if (!active) return;
        setItems(reviews.items);
        setTotal(reviews.total);
        setTotalPages(reviews.totalPages);
        setPage(reviews.page);
        setStats(nextStats);
      })
      .catch((err) => {
        if (!active) return;
        setError(err instanceof Error ? err.message : 'Unable to load reviews.');
        setItems([]);
        setTotal(0);
        setTotalPages(0);
        setStats(null);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [platform, productId, page, minRating, sortBy]);

  function submitProduct(e: FormEvent) {
    e.preventDefault();
    const next = productInput.trim();
    if (!next) {
      setError('Enter a product ID (ASIN or Flipkart product ID).');
      return;
    }
    setError(null);
    setPage(1);
    setStats(null);
    setItems([]);
    setTotal(0);
    setTotalPages(0);
    if (next === productId) {
      void loadReviews(1, minRating, sortBy);
    } else {
      setProductId(next);
    }
  }

  async function runSearch(e: FormEvent) {
    e.preventDefault();
    const query = searchQuery.trim();
    if (!query) {
      setSearchResults(null);
      return;
    }
    setSearching(true);
    setError(null);
    try {
      const qs = new URLSearchParams({
        q: query,
        platform,
        limit: '20',
      });
      const data = await readJson<{ items: HfReviewRecord[] }>(
        await fetch(`/api/reviews/search?${qs.toString()}`),
      );
      setSearchResults(data.items);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to search reviews.');
    } finally {
      setSearching(false);
    }
  }

  const shownItems = searchResults ?? items;

  return (
    <AppShell>
      <div className="space-y-6">
        <div>
          <h1 className="flex items-center gap-2 text-2xl font-bold">
            <Database className="h-6 w-6 text-sky-600" />
            Product Review Archive
          </h1>
          <p className="mt-1 text-sm text-slate-500">
            Query private Hugging Face Parquet shards directly with DuckDB. Reviews are filtered and
            paginated server-side without downloading whole shards into memory.
          </p>
        </div>

        <Card className="space-y-4">
          <form onSubmit={submitProduct} className="grid gap-3 md:grid-cols-[160px_1fr_auto]">
            <div className="space-y-1">
              <label className="text-xs font-medium" htmlFor="archive-platform">
                Platform
              </label>
              <select
                id="archive-platform"
                value={platform}
                onChange={(e) => {
                  setPlatform(e.target.value as 'amazon' | 'flipkart');
                  setPage(1);
                  setSearchResults(null);
                }}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
              >
                {PLATFORMS.map((value) => (
                  <option key={value} value={value}>
                    {value === 'amazon' ? 'Amazon' : 'Flipkart'}
                  </option>
                ))}
              </select>
            </div>
            <div className="space-y-1">
              <label className="text-xs font-medium" htmlFor="archive-product-id">
                Product ID
              </label>
              <Input
                id="archive-product-id"
                value={productInput}
                onChange={(e) => setProductInput(e.target.value)}
                placeholder="e.g. B09XS7JWHH or WATHMUP5YYHYZTRR"
              />
            </div>
            <div className="flex items-end">
              <Button type="submit" className="w-full md:w-auto">
                Load reviews
              </Button>
            </div>
          </form>

          <div className="flex flex-wrap items-center gap-3 border-t border-slate-200 pt-4 dark:border-slate-800">
            <div className="flex items-center gap-2">
              <label className="text-xs font-medium" htmlFor="archive-min-rating">
                Minimum rating
              </label>
              <select
                id="archive-min-rating"
                value={minRating}
                onChange={(e) => {
                  setPage(1);
                  setMinRating(e.target.value);
                }}
                disabled={!productId}
                className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-950"
              >
                <option value="">All ratings</option>
                {[5, 4, 3, 2, 1].map((value) => (
                  <option key={value} value={String(value)}>
                    {value} stars &amp; up
                  </option>
                ))}
              </select>
            </div>
            <div className="flex items-center gap-2">
              <label className="text-xs font-medium" htmlFor="archive-sort">
                Sort
              </label>
              <select
                id="archive-sort"
                value={sortBy}
                onChange={(e) => {
                  setPage(1);
                  setSortBy(e.target.value);
                }}
                disabled={!productId}
                className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-950"
              >
                <option value="newest">Newest first</option>
                <option value="oldest">Oldest first</option>
                <option value="rating_desc">Highest rating</option>
                <option value="rating_asc">Lowest rating</option>
              </select>
            </div>
          </div>
        </Card>

        {error && (
          <Card className="border-red-300 bg-red-50 text-sm text-red-700 dark:bg-red-950/30 dark:text-red-300">
            {error}
          </Card>
        )}

        {stats && (
          <div className="grid gap-4 md:grid-cols-[1fr_2fr]">
            <Card className="space-y-2">
              <p className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                Review statistics
              </p>
              <div className="flex items-baseline gap-3">
                <span className="text-3xl font-bold">{stats.averageRating.toFixed(2)}</span>
                <span className="text-sm text-slate-500">/ 5 average</span>
              </div>
              <p className="text-xs text-slate-500">
                {stats.totalReviews} total review{stats.totalReviews === 1 ? '' : 's'} ·{' '}
                {stats.platform} · {stats.productId}
              </p>
            </Card>
            <Card className="space-y-2">
              <p className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                Star breakdown
              </p>
              {(['5', '4', '3', '2', '1'] as const).map((star) => {
                const count = stats.ratingBreakdown[star] ?? 0;
                const pct = stats.totalReviews ? (count / stats.totalReviews) * 100 : 0;
                return (
                  <div key={star} className="flex items-center gap-3 text-xs">
                    <span className="flex w-10 items-center gap-1 text-slate-600 dark:text-slate-300">
                      {star} <Star className="h-3 w-3 fill-current" />
                    </span>
                    <div className="h-2 flex-1 overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800">
                      <div
                        className="h-full rounded-full bg-sky-500"
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                    <span className="w-10 text-right text-slate-500">{count}</span>
                  </div>
                );
              })}
            </Card>
          </div>
        )}

        {productId && (
          <Card className="space-y-3">
            <form onSubmit={runSearch} className="flex flex-wrap items-end gap-2">
              <div className="min-w-56 flex-1 space-y-1">
                <label className="text-xs font-medium" htmlFor="archive-search">
                  Search review text across {platform}
                </label>
                <Input
                  id="archive-search"
                  value={searchQuery}
                  onChange={(e) => {
                    setSearchQuery(e.target.value);
                    if (!e.target.value) setSearchResults(null);
                  }}
                  placeholder="e.g. battery, heating, camera"
                />
              </div>
              <Button type="submit" variant="outline" disabled={searching}>
                <Search className="h-4 w-4" />
                {searching ? 'Searching...' : 'Search'}
              </Button>
            </form>
            {searchResults && (
              <p className="text-xs text-slate-500">
                Showing {searchResults.length} search result{searchResults.length === 1 ? '' : 's'}{' '}
                <button className="underline" type="button" onClick={() => setSearchResults(null)}>
                  Clear search
                </button>
              </p>
            )}
          </Card>
        )}

        {loading ? (
          <div className="space-y-3">
            {[0, 1, 2].map((item) => (
              <Skeleton key={item} className="h-28" />
            ))}
          </div>
        ) : !productId ? (
          <Card className="text-center text-sm text-slate-500">
            Enter a platform and product ID to load reviews from the private Hugging Face archive.
          </Card>
        ) : shownItems.length === 0 ? (
          <Card className="text-center text-sm text-slate-500">
            {searchResults
              ? 'No matching reviews found.'
              : 'No reviews found in the archive for this product.'}
          </Card>
        ) : (
          <div className="space-y-3">
            {shownItems.map((review) => (
              <Card key={review.review_id} className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge tone="info">{review.platform.toUpperCase()}</Badge>
                    {review.verified_purchase && <Badge tone="success">Verified purchase</Badge>}
                    {review.product_title && (
                      <span className="text-xs text-slate-500">{review.product_title}</span>
                    )}
                  </div>
                  <span className="flex items-center gap-1 text-sm font-semibold text-amber-600 dark:text-amber-400">
                    {review.rating ?? '–'}
                    <Star className="h-3.5 w-3.5 fill-current" />
                  </span>
                </div>
                {review.review_title && <h3 className="font-semibold">{review.review_title}</h3>}
                <p className="text-sm leading-6 text-slate-700 dark:text-slate-300">
                  {review.review_text}
                </p>
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
                  <span>
                    {review.reviewer_name || 'Anonymous'} · {review.review_date || 'Unknown date'}
                  </span>
                  <span className="font-mono">{review.review_id}</span>
                </div>
              </Card>
            ))}
          </div>
        )}

        {!searchResults && totalPages > 0 && (
          <div className="flex items-center justify-center gap-3">
            <Button
              variant="outline"
              size="sm"
              disabled={page <= 1 || loading}
              onClick={() => setPage((value) => Math.max(1, value - 1))}
            >
              Previous
            </Button>
            <span className="text-xs text-slate-500">
              Page {page} of {totalPages} · {total} total
            </span>
            <Button
              variant="outline"
              size="sm"
              disabled={page >= totalPages || loading}
              onClick={() => setPage((value) => Math.min(totalPages, value + 1))}
            >
              Next
            </Button>
          </div>
        )}
      </div>
    </AppShell>
  );
}
