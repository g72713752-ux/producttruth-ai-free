#!/usr/bin/env python3
"""Smoke test for the Hugging Face Parquet review pipeline.

Generates 1,000 synthetic Amazon/Flipkart reviews, writes sorted ZSTD Parquet
shards (or uploads them to a private Hugging Face dataset), then verifies the
web app's DuckDB-backed review endpoints return accurate results.

Usage:
  HF_DATASET_REPO=owner/repo HF_WRITE_TOKEN=... HF_READ_TOKEN=... \\
    python3 scripts/test_hf_pipeline.py

Local offline verification (requires the web app to be started with the same
HF_DATASET_LOCAL_DIR):
  python3 scripts/test_hf_pipeline.py --local-dir /tmp/hf-reviews --base-url http://localhost:3001
"""

from __future__ import annotations

import argparse
import json
import os
import random
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "python"))

from hf_review_pipeline import ReviewBuffer  # noqa: E402


def generate_reviews(run_id: str, total: int = 1000) -> tuple[list[dict], dict]:
    rng = random.Random(42)
    amazon_products = [f"TEST-AMZ-{run_id}-A", f"TEST-AMZ-{run_id}-B"]
    flipkart_products = [f"TEST-FK-{run_id}-A", f"TEST-FK-{run_id}-B"]
    rows: list[dict] = []
    base_time = datetime.now(timezone.utc)
    for index in range(total):
        is_amazon = index % 2 == 0
        products = amazon_products if is_amazon else flipkart_products
        product_id = products[(index // 2) % len(products)]
        platform = "amazon" if is_amazon else "flipkart"
        rating = float(rng.randint(1, 5))
        review_date = (base_time - timedelta(days=rng.randint(1, 900))).date().isoformat()
        rows.append(
            {
                "review_id": f"{run_id}-r{index:04d}",
                "platform": platform,
                "product_id": product_id,
                "product_title": f"Synthetic {platform} Product {product_id}",
                "rating": rating,
                "review_title": f"Title {index} battery experience",
                "review_text": (
                    f"Synthetic review {index} for {platform}: battery life, build quality, "
                    f"and delivery experience. Rating {int(rating)}."
                ),
                "reviewer_name": f"reviewer_{index % 37}",
                "verified_purchase": bool(index % 3 != 0),
                "review_date": review_date,
                "scraped_at": base_time,
            }
        )

    expected: dict[str, dict[str, dict]] = {}
    for platform, products in (("amazon", amazon_products), ("flipkart", flipkart_products)):
        for product_id in products:
            product_rows = [
                row for row in rows if row["platform"] == platform and row["product_id"] == product_id
            ]
            breakdown = {str(star): 0 for star in range(1, 6)}
            for row in product_rows:
                breakdown[str(int(row["rating"]))] += 1
            expected[platform] = expected.get(platform, {})
            expected[platform][product_id] = {
                "count": len(product_rows),
                "average": sum(row["rating"] for row in product_rows) / max(1, len(product_rows)),
                "breakdown": breakdown,
                "min_rating_4_count": sum(1 for row in product_rows if row["rating"] >= 4),
            }
    return rows, expected


def http_get_json(url: str) -> dict:
    request = urllib.request.Request(url, headers={"Accept": "application/json"})
    try:
        with urllib.request.urlopen(request, timeout=120) as response:
            return json.loads(response.read().decode("utf-8"))
    except urllib.error.HTTPError as error:
        body = error.read().decode("utf-8", errors="replace")
        raise RuntimeError(f"GET {url} failed with HTTP {error.code}: {body[:500]}") from error


def _load_dotenv_defaults(path: Path) -> None:
    if not path.exists():
        return
    for raw_line in path.read_text(encoding="utf-8").splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        key = key.strip()
        value = value.strip().strip('"').strip("'")
        if key and key not in os.environ:
            os.environ[key] = value


def main() -> int:
    _load_dotenv_defaults(ROOT / ".env")
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--base-url", default=os.getenv("APP_BASE_URL", "http://localhost:3000"))
    parser.add_argument(
        "--local-dir",
        default=os.getenv("HF_DATASET_LOCAL_DIR", ""),
        help="Write shards to a local directory instead of uploading to Hugging Face (dev/test only).",
    )
    parser.add_argument("--count", type=int, default=1000)
    args = parser.parse_args()

    run_id = uuid.uuid4().hex[:8]
    rows, expected = generate_reviews(run_id, args.count)
    print(f"[1/5] Generated {len(rows)} synthetic reviews (run {run_id})")

    local_dir = args.local_dir.strip() or None
    repo_id = os.getenv("HF_DATASET_REPO")
    write_token = os.getenv("HF_WRITE_TOKEN")
    read_token = os.getenv("HF_READ_TOKEN")
    if not local_dir:
        if not repo_id or not write_token:
            print(
                "ERROR: Set HF_DATASET_REPO and HF_WRITE_TOKEN (and HF_READ_TOKEN for the web app), "
                "or pass --local-dir for offline testing.",
                file=sys.stderr,
            )
            return 2
        if not read_token:
            print(
                "WARNING: HF_READ_TOKEN is not set in this shell; ensure the web app was started with it.",
                file=sys.stderr,
            )

    with ReviewBuffer(
        repo_id=repo_id,
        write_token=write_token,
        local_dir=local_dir,
        max_uncompressed_bytes=40 * 1024 * 1024,
        row_group_size=25000,
    ) as buffer:
        buffer.add_reviews(rows)
        uploaded = buffer.flush()

    if len(uploaded) < 2:
        raise RuntimeError(f"Expected Amazon and Flipkart shards, got: {uploaded}")
    print(f"[2/5] Wrote/uploaded {len(uploaded)} Parquet shards:")
    for shard in uploaded:
        print(
            f"      {shard['platform']}: {shard['row_count']} rows, "
            f"{shard['byte_size']} bytes -> {shard['remote_path']}"
        )
        if shard["local_path"]:
            print(f"      local path: {shard['local_path']}")

    base_url = args.base_url.rstrip("/")
    amazon_product = next(iter(expected["amazon"]))
    flipkart_product = next(iter(expected["flipkart"]))
    amazon_expected = expected["amazon"][amazon_product]
    flipkart_expected = expected["flipkart"][flipkart_product]

    print("[3/5] Verifying GET /api/reviews/{platform}/{productId}")
    page1 = http_get_json(
        f"{base_url}/api/reviews/amazon/{urllib.parse.quote(amazon_product)}?page=1&limit=50&sortBy=rating_desc"
    )
    assert page1["total"] == amazon_expected["count"], (page1["total"], amazon_expected["count"])
    assert len(page1["items"]) == min(50, amazon_expected["count"])
    ratings = [item["rating"] for item in page1["items"]]
    assert ratings == sorted(ratings, reverse=True), "sortBy=rating_desc failed"
    assert all(item["platform"] == "amazon" for item in page1["items"])

    filtered = http_get_json(
        f"{base_url}/api/reviews/flipkart/{urllib.parse.quote(flipkart_product)}?minRating=4&limit=100"
    )
    assert filtered["total"] == flipkart_expected["min_rating_4_count"], (
        filtered["total"],
        flipkart_expected["min_rating_4_count"],
    )
    assert all(item["rating"] >= 4 for item in filtered["items"])

    print("[4/5] Verifying GET /api/reviews/{platform}/{productId}/stats")
    stats = http_get_json(
        f"{base_url}/api/reviews/amazon/{urllib.parse.quote(amazon_product)}/stats"
    )
    assert stats["totalReviews"] == amazon_expected["count"], (stats, amazon_expected)
    assert abs(stats["averageRating"] - amazon_expected["average"]) < 0.01, (
        stats["averageRating"],
        amazon_expected["average"],
    )
    assert stats["ratingBreakdown"] == amazon_expected["breakdown"], (
        stats["ratingBreakdown"],
        amazon_expected["breakdown"],
    )

    print("[5/5] Verifying GET /api/reviews/search")
    search = http_get_json(
        f"{base_url}/api/reviews/search?q=battery&platform=amazon&limit=25"
    )
    assert len(search["items"]) == 25, len(search["items"])
    assert all("battery" in (item["review_text"] + item["review_title"]).lower() for item in search["items"])

    print(
        f"SMOKE TEST PASSED: {len(rows)} reviews, {len(uploaded)} shards, "
        f"product={amazon_product} stats={stats['averageRating']:.2f} avg / {stats['totalReviews']} reviews"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
