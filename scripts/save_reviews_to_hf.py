#!/usr/bin/env python3
"""Persist one product's normalized reviews into the Hugging Face Parquet archive.

Reads a JSON payload from stdin:
  {
    "repo_id": "owner/dataset",
    "write_token": "hf_...",
    "read_token": "hf_...",
    "local_dir": "/optional/local/parquet/root",
    "shard_key": "EKTGU4SVZCSBVBZA",
    "rows": [{review_id, platform, product_id, ...}]
  }

Writes one deterministic shard per product/platform at:
  data/{platform}/{YYYY-MM}/reviews_{shard_key}.parquet
If a shard already exists for that product (in any month), it is merged by
review_id and the same path is updated so repeated/smaller scrapes never delete
or duplicate existing archived reviews. Prints a single JSON object with shard
metadata on stdout.
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import sys
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "python"))

from hf_review_pipeline import ReviewBuffer, normalize_review  # noqa: E402


def _safe_shard_key(value: str) -> str:
    cleaned = re.sub(r"[^A-Za-z0-9._-]+", "_", (value or "").strip()).strip("._-")
    if not cleaned:
        cleaned = hashlib.sha256((value or "product").encode("utf-8")).hexdigest()[:16]
    return cleaned[:96]


def _existing_local_path(local_dir: Path, platform: str, safe_key: str) -> str | None:
    matches = sorted(local_dir.glob(f"data/{platform}/*/reviews_{safe_key}.parquet"))
    if not matches:
        return None
    return matches[0].relative_to(local_dir).as_posix()


def _existing_remote_path(
    repo_id: str, token: str | None, platform: str, safe_key: str
) -> str | None:
    from huggingface_hub import HfApi

    pattern = re.compile(
        rf"^data/{re.escape(platform)}/[^/]+/reviews_{re.escape(safe_key)}\.parquet$"
    )
    last_error: Exception | None = None
    for attempt in range(4):
        try:
            files = HfApi(token=token).list_repo_files(repo_id, repo_type="dataset")
            matches = sorted(path for path in files if pattern.match(path))
            return matches[0] if matches else None
        except Exception as error:  # noqa: BLE001
            last_error = error
            if attempt < 3:
                import time

                time.sleep(1.5 * (attempt + 1))
    print(
        f"Warning: could not list existing dataset files ({last_error}); using default shard path.",
        file=sys.stderr,
    )
    return None


def _load_existing_rows(
    *,
    local_dir: Path | None,
    existing_remote: str | None,
    repo_id: str | None,
    read_token: str | None,
) -> list[dict[str, Any]]:
    if local_dir is not None and existing_remote is not None:
        source_path = local_dir / existing_remote
        if source_path.exists():
            import pyarrow.parquet as pq

            return pq.read_table(source_path).to_pylist()
        return []
    if existing_remote and repo_id:
        try:
            from huggingface_hub import hf_hub_download
            import pyarrow.parquet as pq

            downloaded = hf_hub_download(
                repo_id,
                filename=existing_remote,
                repo_type="dataset",
                token=read_token,
            )
            return pq.read_table(downloaded).to_pylist()
        except Exception as error:  # noqa: BLE001
            print(
                f"Warning: could not read existing shard {existing_remote}: {error}",
                file=sys.stderr,
            )
    return []


def _merge_rows(existing_rows: list[dict[str, Any]], new_rows: list[dict[str, Any]]) -> list[dict[str, Any]]:
    merged: dict[str, dict[str, Any]] = {}
    for row in existing_rows:
        try:
            normalized = normalize_review(row)
        except Exception:  # noqa: BLE001
            continue
        merged[normalized["review_id"]] = normalized
    for row in new_rows:
        normalized = normalize_review(row)
        merged[normalized["review_id"]] = normalized
    return list(merged.values())


def main() -> int:
    try:
        payload = json.load(sys.stdin)
    except Exception as error:  # noqa: BLE001
        print(f"Invalid JSON input: {error}", file=sys.stderr)
        return 2

    rows = payload.get("rows") or []
    if not rows:
        print(json.dumps({"shards": []}))
        return 0

    repo_id = payload.get("repo_id") or os.getenv("HF_DATASET_REPO") or None
    write_token = payload.get("write_token") or os.getenv("HF_WRITE_TOKEN") or None
    read_token = payload.get("read_token") or os.getenv("HF_READ_TOKEN") or write_token
    local_dir_raw = payload.get("local_dir") or os.getenv("HF_DATASET_LOCAL_DIR") or None
    local_dir = Path(local_dir_raw).expanduser().resolve() if local_dir_raw else None
    shard_key = payload.get("shard_key") or str(rows[0].get("product_id") or "product")
    safe_key = _safe_shard_key(shard_key)
    platform = str(rows[0].get("platform") or "unknown").strip().lower()

    if not local_dir and (not repo_id or not write_token):
        print(
            "HF archive is not configured: set HF_DATASET_REPO and HF_WRITE_TOKEN "
            "(or HF_DATASET_LOCAL_DIR).",
            file=sys.stderr,
        )
        return 3

    if local_dir is not None:
        existing_remote = _existing_local_path(local_dir, platform, safe_key)
    else:
        existing_remote = _existing_remote_path(repo_id or "", read_token, platform, safe_key)

    existing_rows = _load_existing_rows(
        local_dir=local_dir,
        existing_remote=existing_remote,
        repo_id=repo_id,
        read_token=read_token,
    )
    merged_rows = _merge_rows(existing_rows, rows)
    if not merged_rows:
        print(json.dumps({"shards": []}))
        return 0

    default_month = datetime.now(timezone.utc).strftime("%Y-%m")

    def build_path(path_platform: str, _now: datetime | None) -> str:
        if existing_remote and path_platform == platform:
            return existing_remote
        return f"data/{path_platform}/{default_month}/reviews_{safe_key}.parquet"

    try:
        with ReviewBuffer(
            repo_id=repo_id,
            write_token=write_token,
            local_dir=local_dir,
            max_uncompressed_bytes=int(payload.get("max_uncompressed_bytes") or 40 * 1024 * 1024),
            row_group_size=int(payload.get("row_group_size") or 25000),
            remote_path_builder=build_path,
            register_atexit=False,
        ) as buffer:
            buffer.add_reviews(merged_rows)
            shards = buffer.flush()
    except Exception as error:  # noqa: BLE001
        print(f"Failed to archive reviews to Hugging Face: {error}", file=sys.stderr)
        return 1

    print(json.dumps({"shards": shards}))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
