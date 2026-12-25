import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { hasLiveHfArchiveConfig, type AppConfig } from '@producttruth/config';

export interface HfArchiveReview {
  reviewId: string;
  rating?: number | null;
  reviewTitle?: string | null;
  reviewText?: string | null;
  reviewerName?: string | null;
  verifiedPurchase?: boolean | null;
  reviewDate?: string | null;
  scrapedAt?: string | null;
}

export interface HfArchiveSyncInput {
  platform: string;
  productId: string;
  productTitle: string;
  shardKey?: string;
  reviews: HfArchiveReview[];
}

export interface HfArchivedShard {
  platform: string;
  local_path: string;
  remote_path: string;
  row_count: number;
  byte_size: number;
  uploaded_at: string;
}

export interface HfArchiveSyncResult {
  enabled: boolean;
  shards: HfArchivedShard[];
}

function resolveArchiveScript(): string | null {
  const candidates = [
    process.env.HF_ARCHIVE_SCRIPT?.trim(),
    resolve(process.cwd(), 'scripts/save_reviews_to_hf.py'),
    resolve(process.cwd(), '../../scripts/save_reviews_to_hf.py'),
  ];
  for (const candidate of candidates) {
    if (candidate && existsSync(candidate)) return candidate;
  }
  return null;
}

function toArchiveRow(input: HfArchiveSyncInput, review: HfArchiveReview) {
  return {
    review_id: review.reviewId,
    platform: input.platform,
    product_id: input.productId,
    product_title: input.productTitle,
    rating: review.rating ?? null,
    review_title: review.reviewTitle ?? '',
    review_text: review.reviewText ?? '',
    reviewer_name: review.reviewerName ?? '',
    verified_purchase: review.verifiedPurchase ?? false,
    review_date: review.reviewDate ? review.reviewDate.slice(0, 10) : '',
    scraped_at: review.scrapedAt ?? new Date().toISOString(),
  };
}

/**
 * Persists one product's accepted reviews as a deterministic Parquet shard in
 * the configured Hugging Face dataset (or local HF_DATASET_LOCAL_DIR).
 *
 * The shard path is data/{platform}/{YYYY-MM}/reviews_{productId}.parquet so
 * re-scraping the same product updates the existing shard rather than
 * duplicating rows in the Review Archive.
 */
export async function syncReviewsToHuggingFace(
  config: Pick<
    AppConfig,
    | 'HF_DATASET_REPO'
    | 'HF_WRITE_TOKEN'
    | 'HF_READ_TOKEN'
    | 'HF_DATASET_LOCAL_DIR'
    | 'HF_PYTHON_BIN'
    | 'HF_UPLOAD_TIMEOUT_MS'
  >,
  input: HfArchiveSyncInput,
): Promise<HfArchiveSyncResult> {
  if (!hasLiveHfArchiveConfig(config as AppConfig)) {
    return { enabled: false, shards: [] };
  }
  if (input.reviews.length === 0) {
    return { enabled: true, shards: [] };
  }
  const scriptPath = resolveArchiveScript();
  if (!scriptPath) {
    throw new Error(
      'Hugging Face review archive script not found (expected scripts/save_reviews_to_hf.py).',
    );
  }
  const pythonBin = config.HF_PYTHON_BIN || 'python3';
  const timeoutMs = config.HF_UPLOAD_TIMEOUT_MS || 120_000;
  const payload = JSON.stringify({
    repo_id: config.HF_DATASET_REPO || null,
    write_token: config.HF_WRITE_TOKEN || null,
    read_token: config.HF_READ_TOKEN || config.HF_WRITE_TOKEN || null,
    local_dir: config.HF_DATASET_LOCAL_DIR || null,
    shard_key: input.shardKey ?? input.productId,
    rows: input.reviews.map((review) => toArchiveRow(input, review)),
  });

  return new Promise<HfArchiveSyncResult>((resolvePromise, reject) => {
    const child = spawn(pythonBin, [scriptPath], {
      cwd: process.cwd(),
      env: process.env,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    let settled = false;
    const finish = (error: Error | null, result?: HfArchiveSyncResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) reject(error);
      else resolvePromise(result ?? { enabled: true, shards: [] });
    };
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      finish(new Error(`Hugging Face review archive timed out after ${timeoutMs}ms.`));
    }, timeoutMs);
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk: string) => {
      stderr += chunk;
    });
    child.on('error', (error) => {
      finish(new Error(`Unable to start Hugging Face review archive: ${error.message}`));
    });
    child.on('close', (code) => {
      if (settled) return;
      if (code !== 0) {
        finish(
          new Error(
            `Hugging Face review archive failed (exit ${code}): ${stderr.trim().slice(0, 500) || 'unknown error'}`,
          ),
        );
        return;
      }
      try {
        const lines = stdout.trim().split(/\r?\n/).filter(Boolean);
        const parsed = JSON.parse(lines[lines.length - 1] ?? '{}') as {
          shards?: HfArchivedShard[];
        };
        finish(null, { enabled: true, shards: parsed.shards ?? [] });
      } catch {
        finish(new Error('Hugging Face review archive returned invalid JSON output.'));
      }
    });
    child.stdin.on('error', () => undefined);
    child.stdin.end(payload);
  });
}
