# Hugging Face + Parquet + DuckDB Review Pipeline

Zero-cost review storage/query pipeline:

```text
Scraper / Apify actor
  → ReviewBuffer (dedupe + normalized schema)
  → sorted ZSTD Parquet shard (25k row groups)
  → private Hugging Face Dataset: data/{platform}/{YYYY-MM}/reviews_*.parquet
        ↓ HTTP Range reads
Web app DuckDB query service (httpfs + hf://)
  → /api/reviews/[platform]/[productId]
  → /api/reviews/[platform]/[productId]/stats
  → /api/reviews/search
  → /reviews Review Archive UI
```

## 1. Create private Hugging Face dataset and tokens

1. Create a **private** dataset repository, e.g. `your-org/producttruth-reviews`.
2. Create fine-grained Hugging Face tokens:
   - **Read token (`HF_READ_TOKEN`)**: read access to that dataset repository.
   - **Write token (`HF_WRITE_TOKEN`)**: write access to that dataset repository.
3. Add to `.env` (never commit):

```env
HF_DATASET_REPO=your-org/producttruth-reviews
HF_WRITE_TOKEN=hf_...
HF_READ_TOKEN=hf_...
HF_REVIEW_CACHE_TTL_MS=60000
# Optional offline/local test only:
# HF_DATASET_LOCAL_DIR=/tmp/hf-reviews
```

## 2. Scraper storage module (Python, usable from your actor)

`python/hf_review_pipeline/storage.py` provides `ReviewBuffer`:

```python
from hf_review_pipeline import ReviewBuffer

with ReviewBuffer() as buffer:
    buffer.add_reviews(normalized_reviews)  # auto-flushes around 40 MB uncompressed
    buffer.flush()  # or automatic on size threshold / close()
```

Behavior:

- Unified schema: `review_id`, `platform`, `product_id`, `product_title`, `rating`,
  `review_title`, `review_text`, `reviewer_name`, `verified_purchase`, `review_date`,
  `scraped_at`.
- Deduplicates by `review_id` or hash of `platform + product_id + reviewer + date`.
- Groups buffered rows by `platform`, sorts by `product_id`, writes ZSTD Parquet with
  `row_group_size=25000` and Parquet statistics.
- Uploads each shard in one request via `huggingface_hub.HfApi().upload_file()` to:
  `data/{platform}/{YYYY-MM}/reviews_{timestamp}_{uuid}.parquet` by default.
- The app's live analysis pipeline automatically archives every non-sample scrape to
  `data/{platform}/{YYYY-MM}/reviews_{externalProductId}.parquet` via
  `scripts/save_reviews_to_hf.py`. Re-scraping the same product overwrites its shard
  instead of duplicating rows in the Review Archive.
- Retries uploads with exponential backoff; deletes the temporary file only after a
  confirmed upload. Failed shard temp files are retained for recovery.

Pipeline integration:

- API in-memory runner and BullMQ worker both call `syncReviewsToHuggingFace()` after
  review normalization/deduplication and before AI analysis, so scraped reviews are
  archived even if the AI stage later fails or is rate-limited.
- Requires `HF_DATASET_REPO` + `HF_WRITE_TOKEN` (or `HF_DATASET_LOCAL_DIR` for local
  offline testing). Unset configuration is a no-op and never blocks analysis.

Install Python dependencies:

```bash
pip install -r requirements-hf-pipeline.txt
```

## 3. Web app query service (DuckDB over HTTP)

`apps/web/lib/reviews/hf-duckdb.ts`:

- Uses `@duckdb/node-api` with `httpfs` and DuckDB `HUGGINGFACE` secret
  (`HF_READ_TOKEN` passed as a bound parameter).
- One reusable in-memory DuckDB instance per server process, serialized query queue,
  `memory_limit='256MB'`, `threads=2`, and short TTL result caching.
- Reads only `data/{platform}/*/*.parquet` glob for product queries and projects only
  required columns; Parquet row-group statistics + sorted `product_id` enable pruning.
- Parameterized SQL only; all values (including the Parquet glob path) are bound params.

Endpoints:

- `GET /api/reviews/[platform]/[productId]?page=1&limit=20&minRating=4&sortBy=newest`
- `GET /api/reviews/[platform]/[productId]/stats`
- `GET /api/reviews/search?q=battery&platform=amazon&limit=20`

Frontend: `/reviews` (Review Archive) shows stats, star breakdown, star filter,
sort, keyword search, skeletons, and pagination.

## 4. Smoke test

Run the web app with `HF_DATASET_REPO`, `HF_READ_TOKEN` set, then:

```bash
HF_DATASET_REPO=your-org/producttruth-reviews \
HF_WRITE_TOKEN=hf_... \
HF_READ_TOKEN=hf_... \
python3 scripts/test_hf_pipeline.py
```

Offline/local verification (no HF tokens):

```bash
# Terminal 1 — serve app against a local Parquet directory
HF_DATASET_LOCAL_DIR=/tmp/hf-reviews PORT=3001 pnpm exec next start -p 3001

# Terminal 2 — write shards locally and verify HTTP endpoints
python3 scripts/test_hf_pipeline.py --local-dir /tmp/hf-reviews --base-url http://localhost:3001
```

The smoke test generates 1,000 Amazon/Flipkart reviews, writes/uploads shards, and
verifies pagination, min-rating filtering, sorting, stats, and search accuracy.
