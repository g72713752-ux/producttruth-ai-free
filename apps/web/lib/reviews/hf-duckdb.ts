import { mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DuckDBInstance, type DuckDBConnection } from '@duckdb/node-api';

export interface HfReviewRecord {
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

export interface ProductReviewStats {
  platform: string;
  productId: string;
  totalReviews: number;
  averageRating: number;
  ratingBreakdown: Record<'1' | '2' | '3' | '4' | '5', number>;
}

export interface ReviewsPageResult {
  platform: string;
  productId: string;
  page: number;
  limit: number;
  total: number;
  totalPages: number;
  items: HfReviewRecord[];
}

export interface GetReviewsOptions {
  page?: number | string;
  limit?: number | string;
  minRating?: number | string;
  sortBy?: string;
}

export interface SearchReviewsOptions {
  platform?: string;
  limit?: number | string;
}

export class ReviewQueryError extends Error {
  constructor(
    public readonly code: string,
    public readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'ReviewQueryError';
  }
}

interface ReviewStoreEnv {
  repo: string | null;
  readToken: string | null;
  localDir: string | null;
}

interface ReviewStoreRuntime {
  instance: DuckDBInstance;
  connection: DuckDBConnection;
  queue: Promise<void>;
  cache: Map<string, { expiresAt: number; value: unknown }>;
}

const GLOBAL_KEY = '__ptHfReviewStoreRuntime__';
const PLATFORM_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/;
const REPO_RE = /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/;
const MAX_PAGE_LIMIT = 100;
const MAX_SEARCH_LIMIT = 100;
const MAX_CACHE_ENTRIES = 200;

type GlobalWithStore = typeof globalThis & {
  [GLOBAL_KEY]?: Promise<ReviewStoreRuntime>;
};

function storeEnv(): ReviewStoreEnv {
  return {
    repo: process.env.HF_DATASET_REPO?.trim() || null,
    readToken: process.env.HF_READ_TOKEN?.trim() || null,
    localDir: process.env.HF_DATASET_LOCAL_DIR?.trim() || null,
  };
}

function cacheTtlMs(): number {
  const raw = Number(process.env.HF_REVIEW_CACHE_TTL_MS ?? '60000');
  return Number.isFinite(raw) && raw >= 0 ? raw : 60_000;
}

function validatePlatform(platform: unknown): string {
  const value = typeof platform === 'string' ? platform.trim().toLowerCase() : '';
  if (!PLATFORM_RE.test(value)) {
    throw new ReviewQueryError(
      'INVALID_PLATFORM',
      400,
      'platform must contain only lowercase letters, digits, underscores, or hyphens.',
    );
  }
  return value;
}

function validateProductId(productId: unknown): string {
  const value = typeof productId === 'string' ? productId.trim() : '';
  if (!value || value.length > 200) {
    throw new ReviewQueryError('INVALID_PRODUCT_ID', 400, 'A valid productId is required.');
  }
  return value;
}

function parsePositiveInt(
  value: unknown,
  fallback: number,
  min: number,
  max: number,
  name: string,
): number {
  if (value === undefined || value === null || value === '') return fallback;
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || !Number.isInteger(parsed)) {
    throw new ReviewQueryError('INVALID_QUERY', 400, `${name} must be an integer.`);
  }
  return Math.min(max, Math.max(min, parsed));
}

function parseMinRating(value: unknown): number | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 1 || parsed > 5) {
    throw new ReviewQueryError('INVALID_QUERY', 400, 'minRating must be between 1 and 5.');
  }
  return parsed;
}

function orderByClause(sortBy: unknown): string {
  const value = typeof sortBy === 'string' ? sortBy.trim().toLowerCase() : 'newest';
  switch (value) {
    case 'oldest':
    case 'date_asc':
      return 'review_date ASC NULLS LAST, review_id ASC';
    case 'rating_desc':
    case 'highest':
      return 'rating DESC NULLS LAST, review_date DESC NULLS LAST, review_id ASC';
    case 'rating_asc':
    case 'lowest':
      return 'rating ASC NULLS LAST, review_date DESC NULLS LAST, review_id ASC';
    case 'newest':
    case 'date_desc':
    default:
      return 'review_date DESC NULLS LAST, review_id ASC';
  }
}

function toIsoString(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'bigint') return value.toString();
  if (typeof value === 'number') return new Date(value).toISOString();
  if (typeof value === 'object') {
    const record = value as { toISOString?: () => string; toString?: () => string };
    if (typeof record.toISOString === 'function') return record.toISOString();
    if (typeof record.toString === 'function') return record.toString();
  }
  return String(value);
}

function mapReviewRow(row: Record<string, unknown>): HfReviewRecord {
  return {
    review_id: String(row.review_id ?? ''),
    platform: String(row.platform ?? ''),
    product_id: String(row.product_id ?? ''),
    product_title: String(row.product_title ?? ''),
    rating: row.rating === null || row.rating === undefined ? null : Number(row.rating),
    review_title: String(row.review_title ?? ''),
    review_text: String(row.review_text ?? ''),
    reviewer_name: String(row.reviewer_name ?? ''),
    verified_purchase:
      row.verified_purchase === null || row.verified_purchase === undefined
        ? null
        : Boolean(row.verified_purchase),
    review_date: String(row.review_date ?? ''),
    scraped_at: toIsoString(row.scraped_at),
  };
}

function isMissingShardError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /no files found|no such file|glob.*no match|http 404|404 not found|cannot open file/i.test(
    message,
  );
}

function parquetGlob(platform?: string): string {
  const env = storeEnv();
  if (!env.localDir && !env.repo) {
    throw new ReviewQueryError(
      'HF_DATASET_REPO_MISSING',
      503,
      'HF_DATASET_REPO is not configured.',
    );
  }
  if (env.repo && !REPO_RE.test(env.repo)) {
    throw new ReviewQueryError(
      'HF_DATASET_REPO_INVALID',
      503,
      'HF_DATASET_REPO must be in owner/repository format.',
    );
  }
  if (env.localDir) {
    const root = env.localDir.replace(/\/+$/, '');
    return platform ? `${root}/data/${platform}/*/*.parquet` : `${root}/data/*/*/*.parquet`;
  }
  const base = `hf://datasets/${env.repo}/data`;
  return platform ? `${base}/${platform}/*/*.parquet` : `${base}/*/*/*.parquet`;
}

async function initializeRuntime(): Promise<ReviewStoreRuntime> {
  const env = storeEnv();
  if (!env.localDir && !env.readToken) {
    throw new ReviewQueryError(
      'HF_READ_TOKEN_MISSING',
      503,
      'HF_READ_TOKEN is not configured for the private Hugging Face dataset.',
    );
  }
  const instance = await DuckDBInstance.create(':memory:');
  const connection = await instance.connect();
  await connection.run("SET memory_limit='256MB'");
  await connection.run('SET threads=2');
  await connection.run('SET preserve_insertion_order=false');
  try {
    await connection.run('INSTALL httpfs');
  } catch {
    // Extension may already be installed in the packaged runtime.
  }
  await connection.run('LOAD httpfs');
  const tempDirectory = join(tmpdir(), 'pt-hf-review-duckdb');
  mkdirSync(tempDirectory, { recursive: true });
  await connection.run('SET temp_directory = ?', [tempDirectory]);
  if (!env.localDir) {
    await connection.run('CREATE OR REPLACE SECRET hf_review_read (TYPE HUGGINGFACE, TOKEN ?)', [
      env.readToken!,
    ]);
  }
  return {
    instance,
    connection,
    queue: Promise.resolve(),
    cache: new Map(),
  };
}

async function getRuntime(): Promise<ReviewStoreRuntime> {
  const globalStore = globalThis as GlobalWithStore;
  if (!globalStore[GLOBAL_KEY]) {
    globalStore[GLOBAL_KEY] = initializeRuntime().catch((error) => {
      delete globalStore[GLOBAL_KEY];
      throw error;
    });
  }
  try {
    return await globalStore[GLOBAL_KEY]!;
  } catch (error) {
    if (error instanceof ReviewQueryError) throw error;
    if (error instanceof Error && /HF_READ_TOKEN|HF_DATASET_REPO/.test(error.message)) {
      throw new ReviewQueryError('HF_CONFIG_INVALID', 503, error.message);
    }
    throw error;
  }
}

async function withSerializedConnection<T>(
  work: (connection: DuckDBConnection) => Promise<T>,
): Promise<T> {
  const runtime = await getRuntime();
  const previous = runtime.queue;
  let release!: () => void;
  runtime.queue = new Promise<void>((resolve) => {
    release = resolve;
  });
  await previous;
  try {
    return await work(runtime.connection);
  } finally {
    release();
  }
}

function cacheGet<T>(runtime: ReviewStoreRuntime, key: string): T | undefined {
  if (cacheTtlMs() <= 0) return undefined;
  const entry = runtime.cache.get(key);
  if (!entry) return undefined;
  if (Date.now() > entry.expiresAt) {
    runtime.cache.delete(key);
    return undefined;
  }
  return entry.value as T;
}

function cacheSet(runtime: ReviewStoreRuntime, key: string, value: unknown): void {
  const ttl = cacheTtlMs();
  if (ttl <= 0) return;
  if (runtime.cache.size >= MAX_CACHE_ENTRIES) {
    const firstKey = runtime.cache.keys().next().value;
    if (firstKey) runtime.cache.delete(firstKey);
  }
  runtime.cache.set(key, { expiresAt: Date.now() + ttl, value });
}

async function cachedQuery<T>(
  key: string,
  work: (connection: DuckDBConnection) => Promise<T>,
): Promise<T> {
  const runtime = await getRuntime();
  const cached = cacheGet<T>(runtime, key);
  if (cached !== undefined) return cached;
  const result = await withSerializedConnection(work);
  cacheSet(runtime, key, result);
  return result;
}

async function queryRows(
  connection: DuckDBConnection,
  sql: string,
  values: unknown[],
): Promise<Record<string, unknown>[]> {
  const reader = await connection.runAndReadAll(sql, values as never[]);
  return reader.getRowObjects() as Record<string, unknown>[];
}

export async function getReviewsByProduct(
  platform: string,
  productId: string,
  options: GetReviewsOptions = {},
): Promise<ReviewsPageResult> {
  const safePlatform = validatePlatform(platform);
  const safeProductId = validateProductId(productId);
  const page = parsePositiveInt(options.page, 1, 1, 100_000, 'page');
  const limit = parsePositiveInt(options.limit, 20, 1, MAX_PAGE_LIMIT, 'limit');
  const minRating = parseMinRating(options.minRating);
  const orderBy = orderByClause(options.sortBy);
  const glob = parquetGlob(safePlatform);
  const cacheKey = JSON.stringify([
    'product',
    safePlatform,
    safeProductId,
    page,
    limit,
    minRating ?? null,
    orderBy,
  ]);

  return cachedQuery<ReviewsPageResult>(cacheKey, async (connection) => {
    const whereParts = ['platform = $2', 'product_id = $3'];
    const baseParams: unknown[] = [glob, safePlatform, safeProductId];
    if (minRating !== undefined) {
      baseParams.push(minRating);
      whereParts.push(`rating >= $${baseParams.length}`);
    }
    const whereSql = whereParts.join(' AND ');
    try {
      const countRows = await queryRows(
        connection,
        `SELECT COUNT(*)::BIGINT AS total FROM read_parquet($1) WHERE ${whereSql}`,
        baseParams,
      );
      const total = Number(countRows[0]?.total ?? 0);
      const offset = (page - 1) * limit;
      const params = [...baseParams, limit, offset];
      const limitParam = `$${baseParams.length + 1}`;
      const offsetParam = `$${baseParams.length + 2}`;
      const rows = await queryRows(
        connection,
        `SELECT review_id, platform, product_id, product_title, rating::DOUBLE AS rating,
                review_title, review_text, reviewer_name, verified_purchase,
                review_date, scraped_at
         FROM read_parquet($1)
         WHERE ${whereSql}
         ORDER BY ${orderBy}
         LIMIT ${limitParam} OFFSET ${offsetParam}`,
        params,
      );
      return {
        platform: safePlatform,
        productId: safeProductId,
        page,
        limit,
        total,
        totalPages: total === 0 ? 0 : Math.ceil(total / limit),
        items: rows.map(mapReviewRow),
      };
    } catch (error) {
      if (isMissingShardError(error)) {
        return {
          platform: safePlatform,
          productId: safeProductId,
          page,
          limit,
          total: 0,
          totalPages: 0,
          items: [],
        };
      }
      throw error;
    }
  });
}

export async function getProductReviewStats(
  platform: string,
  productId: string,
): Promise<ProductReviewStats> {
  const safePlatform = validatePlatform(platform);
  const safeProductId = validateProductId(productId);
  const glob = parquetGlob(safePlatform);
  const cacheKey = JSON.stringify(['stats', safePlatform, safeProductId]);
  return cachedQuery<ProductReviewStats>(cacheKey, async (connection) => {
    try {
      const rows = await queryRows(
        connection,
        `SELECT COUNT(*)::BIGINT AS total_reviews,
                COALESCE(AVG(rating), 0)::DOUBLE AS average_rating,
                COUNT(*) FILTER (WHERE rating >= 4.5)::BIGINT AS rating_5,
                COUNT(*) FILTER (WHERE rating >= 3.5 AND rating < 4.5)::BIGINT AS rating_4,
                COUNT(*) FILTER (WHERE rating >= 2.5 AND rating < 3.5)::BIGINT AS rating_3,
                COUNT(*) FILTER (WHERE rating >= 1.5 AND rating < 2.5)::BIGINT AS rating_2,
                COUNT(*) FILTER (WHERE rating >= 0.5 AND rating < 1.5)::BIGINT AS rating_1
         FROM read_parquet($1)
         WHERE platform = $2 AND product_id = $3`,
        [glob, safePlatform, safeProductId],
      );
      const row = rows[0] ?? {};
      return {
        platform: safePlatform,
        productId: safeProductId,
        totalReviews: Number(row.total_reviews ?? 0),
        averageRating: Number(row.average_rating ?? 0),
        ratingBreakdown: {
          '1': Number(row.rating_1 ?? 0),
          '2': Number(row.rating_2 ?? 0),
          '3': Number(row.rating_3 ?? 0),
          '4': Number(row.rating_4 ?? 0),
          '5': Number(row.rating_5 ?? 0),
        },
      };
    } catch (error) {
      if (isMissingShardError(error)) {
        return {
          platform: safePlatform,
          productId: safeProductId,
          totalReviews: 0,
          averageRating: 0,
          ratingBreakdown: { '1': 0, '2': 0, '3': 0, '4': 0, '5': 0 },
        };
      }
      throw error;
    }
  });
}

export async function searchReviews(
  query: string,
  options: SearchReviewsOptions = {},
): Promise<{ query: string; platform: string | null; limit: number; items: HfReviewRecord[] }> {
  const q = typeof query === 'string' ? query.trim() : '';
  if (!q || q.length > 200) {
    throw new ReviewQueryError(
      'INVALID_QUERY',
      400,
      'A search query between 1 and 200 characters is required.',
    );
  }
  const platform = options.platform ? validatePlatform(options.platform) : undefined;
  const limit = parsePositiveInt(options.limit, 20, 1, MAX_SEARCH_LIMIT, 'limit');
  const glob = parquetGlob(platform);
  const pattern = `%${q}%`;
  const cacheKey = JSON.stringify(['search', q.toLowerCase(), platform ?? null, limit]);

  return cachedQuery(cacheKey, async (connection) => {
    const params: unknown[] = [glob, pattern];
    let where = '(review_title ILIKE $2 OR review_text ILIKE $2)';
    if (platform) {
      params.push(platform);
      where += ` AND platform = $${params.length}`;
    }
    params.push(limit);
    const limitParam = `$${params.length}`;
    try {
      const rows = await queryRows(
        connection,
        `SELECT review_id, platform, product_id, product_title, rating::DOUBLE AS rating,
                review_title, review_text, reviewer_name, verified_purchase,
                review_date, scraped_at
         FROM read_parquet($1)
         WHERE ${where}
         ORDER BY review_date DESC NULLS LAST, review_id ASC
         LIMIT ${limitParam}`,
        params,
      );
      return {
        query: q,
        platform: platform ?? null,
        limit,
        items: rows.map(mapReviewRow),
      };
    } catch (error) {
      if (isMissingShardError(error)) {
        return { query: q, platform: platform ?? null, limit, items: [] };
      }
      throw error;
    }
  });
}

export function resetHfReviewStoreForTests(): void {
  const globalStore = globalThis as GlobalWithStore;
  delete globalStore[GLOBAL_KEY];
}

export function toReviewQueryError(error: unknown): ReviewQueryError {
  if (error instanceof ReviewQueryError) return error;
  const message = error instanceof Error ? error.message : 'Unexpected review query error.';
  return new ReviewQueryError('HF_REVIEW_QUERY_FAILED', 502, message.slice(0, 500));
}
