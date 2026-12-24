import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DuckDBInstance } from '@duckdb/node-api';
import {
  getProductReviewStats,
  getReviewsByProduct,
  resetHfReviewStoreForTests,
  ReviewQueryError,
  searchReviews,
} from './hf-duckdb';

describe('Hugging Face DuckDB review query service (local parquet fixtures)', () => {
  let root: string;
  const originalEnv = { ...process.env };

  beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), 'pt-hf-reviews-unit-'));
    mkdirSync(join(root, 'data', 'amazon', '2026-12'), { recursive: true });
    const parquetPath = join(
      root,
      'data',
      'amazon',
      '2026-12',
      'reviews_20261224T000000Z_test.parquet',
    );
    const instance = await DuckDBInstance.create(':memory:');
    const connection = await instance.connect();
    const escaped = parquetPath.replace(/'/g, "''");
    await connection.run(`COPY (
      SELECT * FROM (VALUES
        ('r1','amazon','B001','Headphones',5.0,'Great battery','Battery life is excellent','Alice',true,'2026-12-01','2026-12-02 10:00:00+00'),
        ('r2','amazon','B001','Headphones',4.0,'Good sound','Clear audio and battery lasts long','Bob',true,'2026-11-20','2026-12-02 10:00:00+00'),
        ('r3','amazon','B001','Headphones',2.0,'Weak hinge','Battery is fine but hinge creaks','Carol',false,'2026-10-15','2026-12-02 10:00:00+00'),
        ('r4','amazon','B002','Phone',3.0,'Average camera','Battery is okay','Dave',true,'2026-09-01','2026-12-02 10:00:00+00')
      ) AS t(review_id, platform, product_id, product_title, rating, review_title, review_text, reviewer_name, verified_purchase, review_date, scraped_at)
    ) TO '${escaped}' (FORMAT PARQUET, COMPRESSION ZSTD, ROW_GROUP_SIZE 25000)`);
    process.env.HF_DATASET_LOCAL_DIR = root;
    delete process.env.HF_DATASET_REPO;
    delete process.env.HF_READ_TOKEN;
    process.env.HF_REVIEW_CACHE_TTL_MS = '0';
    resetHfReviewStoreForTests();
  });

  afterEach(() => {
    resetHfReviewStoreForTests();
    process.env = { ...originalEnv };
    rmSync(root, { recursive: true, force: true });
  });

  it('queries paginated reviews with minimum rating and sorting', async () => {
    const result = await getReviewsByProduct('amazon', 'B001', {
      page: 1,
      limit: 2,
      minRating: 4,
      sortBy: 'rating_desc',
    });
    expect(result.total).toBe(2);
    expect(result.totalPages).toBe(1);
    expect(result.items.map((item) => item.review_id)).toEqual(['r1', 'r2']);
    expect(result.items[0]?.rating).toBe(5);
    expect(result.items[0]?.verified_purchase).toBe(true);
    expect(typeof result.items[0]?.scraped_at).toBe('string');
  });

  it('returns aggregate product stats and 1-5 star breakdown', async () => {
    const stats = await getProductReviewStats('amazon', 'B001');
    expect(stats.totalReviews).toBe(3);
    expect(stats.averageRating).toBeCloseTo(11 / 3, 4);
    expect(stats.ratingBreakdown).toEqual({ '1': 0, '2': 1, '3': 0, '4': 1, '5': 1 });
  });

  it('performs case-insensitive keyword search with capped limit', async () => {
    const result = await searchReviews('BATTERY', { platform: 'amazon', limit: 10 });
    expect(result.items.map((item) => item.review_id).sort()).toEqual(['r1', 'r2', 'r3', 'r4']);
    const limited = await searchReviews('battery', { platform: 'amazon', limit: 1 });
    expect(limited.items).toHaveLength(1);
  });

  it('returns empty results when product or shard is missing', async () => {
    const missingProduct = await getReviewsByProduct('amazon', 'NOPE');
    expect(missingProduct.total).toBe(0);
    expect(missingProduct.items).toEqual([]);
    const missingPlatform = await getReviewsByProduct('flipkart', 'B001');
    expect(missingPlatform.total).toBe(0);
    const stats = await getProductReviewStats('flipkart', 'B001');
    expect(stats.totalReviews).toBe(0);
    expect(stats.averageRating).toBe(0);
  });

  it('reports missing HF_READ_TOKEN clearly', async () => {
    delete process.env.HF_DATASET_LOCAL_DIR;
    process.env.HF_DATASET_REPO = 'owner/private-reviews';
    process.env.HF_READ_TOKEN = '';
    resetHfReviewStoreForTests();
    await expect(getReviewsByProduct('amazon', 'B001')).rejects.toMatchObject({
      code: 'HF_READ_TOKEN_MISSING',
      status: 503,
    });
    expect(await getProductReviewStats('amazon', 'B001').catch((e) => e)).toBeInstanceOf(
      ReviewQueryError,
    );
  });
});
