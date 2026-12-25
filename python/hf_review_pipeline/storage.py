"""Batch, normalize, sort, write ZSTD Parquet shards, and upload them to Hugging Face.

Designed for use by self-hosted Apify actors or standalone scraper scripts.
Each shard contains one platform partition and is sorted by product_id so DuckDB
can prune Parquet row groups over HTTP Range requests.
"""

from __future__ import annotations

import atexit
import hashlib
import logging
import os
import tempfile
import time
import uuid
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable, Iterable, Mapping

import pyarrow as pa
import pyarrow.parquet as pq

logger = logging.getLogger(__name__)

DEFAULT_MAX_UNCOMPRESSED_BYTES = 40 * 1024 * 1024  # 30-50 MB target range
DEFAULT_ROW_GROUP_SIZE = 25_000
DEFAULT_MAX_UPLOAD_RETRIES = 5
DEFAULT_RETRY_BASE_DELAY_SECONDS = 1.0
DEFAULT_COMPRESSION = "zstd"

REVIEW_SCHEMA = pa.schema(
    [
        pa.field("review_id", pa.string()),
        pa.field("platform", pa.string()),
        pa.field("product_id", pa.string()),
        pa.field("product_title", pa.string()),
        pa.field("rating", pa.float32()),
        pa.field("review_title", pa.string()),
        pa.field("review_text", pa.string()),
        pa.field("reviewer_name", pa.string()),
        pa.field("verified_purchase", pa.bool_()),
        pa.field("review_date", pa.string()),
        pa.field("scraped_at", pa.timestamp("us", tz="UTC")),
    ]
)


class UploadError(RuntimeError):
    """Raised when a Parquet shard cannot be uploaded after retries."""


@dataclass(frozen=True)
class UploadResult:
    local_path: str
    remote_path: str
    row_count: int
    byte_size: int
    uploaded_at: str


def _utc_now() -> datetime:
    return datetime.now(timezone.utc)


def _coerce_datetime(value: Any) -> datetime:
    if isinstance(value, datetime):
        if value.tzinfo is None:
            return value.replace(tzinfo=timezone.utc)
        return value.astimezone(timezone.utc)
    if isinstance(value, (int, float)):
        return datetime.fromtimestamp(float(value) / 1000.0, tz=timezone.utc)
    if isinstance(value, str) and value.strip():
        raw = value.strip()
        if raw.endswith("Z"):
            raw = raw[:-1] + "+00:00"
        try:
            parsed = datetime.fromisoformat(raw)
            if parsed.tzinfo is None:
                return parsed.replace(tzinfo=timezone.utc)
            return parsed.astimezone(timezone.utc)
        except ValueError:
            pass
    return _utc_now()


def _coerce_bool(value: Any) -> bool:
    if isinstance(value, bool):
        return value
    if isinstance(value, (int, float)):
        return bool(value)
    if isinstance(value, str):
        return value.strip().lower() in {"1", "true", "yes", "y", "verified"}
    return False


def _coerce_float(value: Any) -> float | None:
    if value is None or value == "":
        return None
    try:
        return float(value)
    except (TypeError, ValueError):
        return None


def _string(value: Any, default: str = "") -> str:
    if value is None:
        return default
    return str(value).strip()


def _dedupe_seed(row: Mapping[str, Any]) -> str:
    return "|".join(
        [
            _string(row.get("platform")).lower(),
            _string(row.get("product_id")),
            _string(row.get("reviewer_name")).lower(),
            _string(row.get("review_date")),
        ]
    )


def normalize_review(raw: Mapping[str, Any], *, default_platform: str | None = None) -> dict[str, Any]:
    """Normalize an arbitrary scraper mapping into the unified review schema."""

    platform = _string(raw.get("platform") or default_platform).lower()
    if not platform:
        raise ValueError("platform is required for a review record")
    product_id = _string(raw.get("product_id"))
    if not product_id:
        raise ValueError("product_id is required for a review record")

    review_id = _string(raw.get("review_id"))
    dedupe_seed = _dedupe_seed({**dict(raw), "platform": platform})
    if not review_id:
        review_id = hashlib.sha256(dedupe_seed.encode("utf-8")).hexdigest()[:32]

    review_date_raw = raw.get("review_date")
    review_date = _string(review_date_raw)
    if isinstance(review_date_raw, datetime):
        review_date = review_date_raw.astimezone(timezone.utc).date().isoformat()
    elif review_date and "T" in review_date:
        review_date = review_date[:10]

    scraped_raw = raw.get("scraped_at")
    scraped_at = (
        _coerce_datetime(scraped_raw) if scraped_raw is not None else _utc_now()
    )

    return {
        "review_id": review_id,
        "platform": platform,
        "product_id": product_id,
        "product_title": _string(raw.get("product_title")),
        "rating": _coerce_float(raw.get("rating")),
        "review_title": _string(raw.get("review_title")),
        "review_text": _string(raw.get("review_text")),
        "reviewer_name": _string(raw.get("reviewer_name")),
        "verified_purchase": _coerce_bool(raw.get("verified_purchase")),
        "review_date": review_date,
        "scraped_at": scraped_at,
    }


def _estimate_row_bytes(row: Mapping[str, Any]) -> int:
    total = 128
    for value in (
        row.get("review_id"),
        row.get("platform"),
        row.get("product_id"),
        row.get("product_title"),
        row.get("review_title"),
        row.get("review_text"),
        row.get("reviewer_name"),
        row.get("review_date"),
    ):
        if value:
            total += len(str(value).encode("utf-8"))
    return total


def _dedupe_key(row: Mapping[str, Any]) -> str:
    review_id = _string(row.get("review_id"))
    if review_id:
        return f"rid:{review_id}"
    return f"hash:{_dedupe_seed(row)}"


def build_remote_shard_path(platform: str, *, now: datetime | None = None) -> str:
    """Build data/{platform}/{YYYY-MM}/reviews_{timestamp}_{uuid}.parquet."""

    platform = platform.strip().lower()
    if not platform or "/" in platform or "\\" in platform or ".." in platform:
        raise ValueError("invalid platform name")
    stamp_source = now or _utc_now()
    month = stamp_source.strftime("%Y-%m")
    timestamp = stamp_source.strftime("%Y%m%dT%H%M%SZ")
    return f"data/{platform}/{month}/reviews_{timestamp}_{uuid.uuid4().hex[:12]}.parquet"


def _is_retryable_upload_error(error: Exception) -> bool:
    status = getattr(getattr(error, "response", None), "status_code", None)
    if isinstance(status, int):
        if status == 429 or status >= 500 or status == 408:
            return True
        if 400 <= status < 500:
            return False
    return isinstance(
        error,
        (
            ConnectionError,
            TimeoutError,
            OSError,
            pa.ArrowException,
        ),
    ) or any(
        marker in str(error).lower()
        for marker in ("timeout", "connection", "network", "temporar", "502", "503", "504", "429")
    )


class ReviewBuffer:
    """In-memory review buffer with deduplication, Parquet flushing, and HF uploads.

    Example:
        with ReviewBuffer(repo_id="me/private-reviews", write_token=token) as buf:
            buf.add_reviews(scraped_reviews)
            buf.flush()  # or automatic on size threshold / close()
    """

    def __init__(
        self,
        *,
        repo_id: str | None = None,
        write_token: str | None = None,
        local_dir: str | Path | None = None,
        max_uncompressed_bytes: int = DEFAULT_MAX_UNCOMPRESSED_BYTES,
        row_group_size: int = DEFAULT_ROW_GROUP_SIZE,
        max_upload_retries: int = DEFAULT_MAX_UPLOAD_RETRIES,
        retry_base_delay_seconds: float = DEFAULT_RETRY_BASE_DELAY_SECONDS,
        compression: str = DEFAULT_COMPRESSION,
        upload_fn: Callable[[str, str], Any] | None = None,
        remote_path_builder: Callable[[str, datetime | None], str] | None = None,
        register_atexit: bool = True,
    ) -> None:
        self.repo_id = repo_id or os.getenv("HF_DATASET_REPO")
        self.write_token = write_token or os.getenv("HF_WRITE_TOKEN")
        self.local_dir = Path(local_dir).expanduser().resolve() if local_dir else None
        if not self.repo_id and not self.local_dir:
            raise ValueError("HF_DATASET_REPO (or local_dir) is required")
        if not self.local_dir and not self.write_token and upload_fn is None:
            raise ValueError("HF_WRITE_TOKEN is required for Hugging Face uploads")
        if max_uncompressed_bytes <= 0:
            raise ValueError("max_uncompressed_bytes must be positive")
        if row_group_size <= 0:
            raise ValueError("row_group_size must be positive")

        self.max_uncompressed_bytes = max_uncompressed_bytes
        self.row_group_size = row_group_size
        self.max_upload_retries = max_upload_retries
        self.retry_base_delay_seconds = retry_base_delay_seconds
        self.compression = compression
        self._upload_fn = upload_fn
        self._remote_path_builder = remote_path_builder
        self._rows: dict[str, dict[str, Any]] = {}
        self._estimated_bytes = 0
        self._closed = False
        if register_atexit:
            atexit.register(self._safe_close)

    def __enter__(self) -> "ReviewBuffer":
        return self

    def __exit__(self, exc_type: Any, exc: Any, tb: Any) -> None:
        self.close()

    def __len__(self) -> int:
        return len(self._rows)

    @property
    def estimated_uncompressed_bytes(self) -> int:
        return self._estimated_bytes

    def add_review(self, raw: Mapping[str, Any], *, platform: str | None = None) -> None:
        if self._closed:
            raise RuntimeError("ReviewBuffer is closed")
        row = normalize_review(raw, default_platform=platform)
        key = _dedupe_key(row)
        if key in self._rows:
            return
        self._rows[key] = row
        self._estimated_bytes += _estimate_row_bytes(row)
        if self._estimated_bytes >= self.max_uncompressed_bytes:
            self.flush()

    def add_reviews(
        self, rows: Iterable[Mapping[str, Any]], *, platform: str | None = None
    ) -> None:
        for row in rows:
            self.add_review(row, platform=platform)

    def _write_platform_shard(
        self, platform: str, rows: list[dict[str, Any]], *, now: datetime | None = None
    ) -> tuple[Path, str, int]:
        table = pa.Table.from_pylist(rows, schema=REVIEW_SCHEMA)
        # Sort by product_id so Parquet min/max statistics prune row groups.
        table = table.sort_by(
            [("product_id", "ascending"), ("review_id", "ascending")]
        )
        remote_path = (
            self._remote_path_builder(platform, now)
            if self._remote_path_builder is not None
            else build_remote_shard_path(platform, now=now)
        )
        fd, tmp_name = tempfile.mkstemp(prefix="pt_reviews_", suffix=".parquet")
        os.close(fd)
        tmp_path = Path(tmp_name)
        pq.write_table(
            table,
            tmp_path,
            compression=self.compression,
            row_group_size=self.row_group_size,
            use_dictionary=True,
            write_statistics=True,
        )
        return tmp_path, remote_path, table.num_rows

    def _default_upload(self, local_path: str, remote_path: str) -> Any:
        from huggingface_hub import HfApi

        api = HfApi(token=self.write_token)
        return api.upload_file(
            path_or_fileobj=local_path,
            path_in_repo=remote_path,
            repo_id=self.repo_id,
            repo_type="dataset",
            commit_message=f"Add review shard {remote_path}",
        )

    def _upload_with_retry(self, local_path: str, remote_path: str) -> Any:
        uploader = self._upload_fn or self._default_upload
        last_error: Exception | None = None
        for attempt in range(self.max_upload_retries + 1):
            try:
                return uploader(local_path, remote_path)
            except Exception as error:  # noqa: BLE001 - classified below
                last_error = error
                if attempt >= self.max_upload_retries or not _is_retryable_upload_error(error):
                    break
                delay = self.retry_base_delay_seconds * (2 ** attempt)
                logger.warning(
                    "HF upload attempt %s/%s failed for %s: %s; retrying in %.1fs",
                    attempt + 1,
                    self.max_upload_retries + 1,
                    remote_path,
                    error,
                    delay,
                )
                time.sleep(delay)
        raise UploadError(
            f"Failed to upload {local_path} to {remote_path}: {last_error}"
        ) from last_error

    def flush(self) -> list[dict[str, Any]]:
        """Write and upload one shard per platform currently buffered."""

        if not self._rows:
            return []
        snapshot = list(self._rows.values())
        platforms: dict[str, list[dict[str, Any]]] = {}
        for row in snapshot:
            platforms.setdefault(row["platform"], []).append(row)

        results: list[dict[str, Any]] = []
        now = _utc_now()
        for platform, rows in platforms.items():
            tmp_path, remote_path, row_count = self._write_platform_shard(
                platform, rows, now=now
            )
            if self.local_dir is not None:
                destination = self.local_dir / remote_path
                destination.parent.mkdir(parents=True, exist_ok=True)
                os.replace(tmp_path, destination)
                local_after = str(destination)
                byte_size = destination.stat().st_size
            else:
                try:
                    self._upload_with_retry(str(tmp_path), remote_path)
                except Exception:
                    # Keep temp shard on failure for recovery; do not delete it.
                    logger.error(
                        "Upload failed; leaving temporary shard at %s for recovery",
                        tmp_path,
                    )
                    raise
                byte_size = tmp_path.stat().st_size
                tmp_path.unlink(missing_ok=True)
                local_after = ""

            # Drop only successfully uploaded rows; failed platforms remain buffered.
            for row in rows:
                self._rows.pop(_dedupe_key(row), None)
            self._estimated_bytes = sum(
                _estimate_row_bytes(row) for row in self._rows.values()
            )
            results.append(
                {
                    "platform": platform,
                    "local_path": local_after,
                    "remote_path": remote_path,
                    "row_count": row_count,
                    "byte_size": byte_size,
                    "uploaded_at": _utc_now().isoformat(),
                }
            )

        return results

    def close(self) -> list[dict[str, Any]]:
        if self._closed:
            return []
        self._closed = True
        return self.flush() if self._rows else []

    def _safe_close(self) -> None:
        try:
            self.close()
        except Exception as error:  # noqa: BLE001
            logger.error("ReviewBuffer shutdown flush failed: %s", error)

