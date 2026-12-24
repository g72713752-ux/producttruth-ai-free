-- ProductTruth AI — Atomic Idempotent Review Upsert (Race-Safe)
-- Adds a unique constraint on (product_listing_id, content_hash) and a DB-side
-- upsert RPC so concurrent workers cannot insert duplicate reviews.

-- Clean up pre-existing duplicate content hashes before enforcing uniqueness.
-- Keep the earliest row per (product_listing_id, content_hash).
WITH ranked AS (
  SELECT
    id,
    row_number() OVER (
      PARTITION BY product_listing_id, content_hash
      ORDER BY created_at ASC, id ASC
    ) AS rn
  FROM public.reviews
)
DELETE FROM public.reviews r
USING ranked
WHERE r.id = ranked.id
  AND ranked.rn > 1;

DROP INDEX IF EXISTS public.idx_reviews_listing_hash;
CREATE UNIQUE INDEX IF NOT EXISTS idx_reviews_listing_hash_unique
  ON public.reviews(product_listing_id, content_hash);

CREATE OR REPLACE FUNCTION public.upsert_reviews_idempotently(
  p_product_listing_id UUID,
  p_rows JSONB
)
RETURNS TABLE (
  candidate_id UUID,
  review_id UUID,
  inserted BOOLEAN
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_item JSONB;
  v_candidate_id UUID;
  v_source_review_id TEXT;
  v_content_hash TEXT;
  v_persisted_id UUID;
  v_inserted_id UUID;
  v_inserted BOOLEAN;
BEGIN
  IF p_rows IS NULL OR jsonb_typeof(p_rows) <> 'array' THEN
    RAISE EXCEPTION 'p_rows must be a JSON array';
  END IF;

  -- Serialize concurrent upserts for the same listing so the dedupe lookup is deterministic.
  PERFORM pg_advisory_xact_lock(hashtextextended(p_product_listing_id::TEXT, 0));

  FOR v_item IN SELECT value FROM jsonb_array_elements(p_rows)
  LOOP
    v_candidate_id := (v_item->>'id')::UUID;
    v_source_review_id := NULLIF(v_item->>'source_review_id', '');
    v_content_hash := COALESCE(v_item->>'content_hash', '');
    v_inserted_id := NULL;

    INSERT INTO public.reviews (
      id,
      product_listing_id,
      source_review_id,
      rating,
      rating_scale,
      title,
      review_text,
      review_date,
      verified_purchase,
      helpful_votes,
      variant,
      source_url,
      content_hash,
      raw_dataset_file_id,
      is_sample,
      scraped_at,
      created_at
    )
    VALUES (
      v_candidate_id,
      p_product_listing_id,
      v_source_review_id,
      NULLIF(v_item->>'rating', '')::NUMERIC,
      COALESCE(NULLIF(v_item->>'rating_scale', '')::NUMERIC, 5),
      v_item->>'title',
      v_item->>'review_text',
      NULLIF(v_item->>'review_date', '')::TIMESTAMPTZ,
      CASE
        WHEN v_item->>'verified_purchase' IS NULL THEN NULL
        ELSE (v_item->>'verified_purchase')::BOOLEAN
      END,
      CASE
        WHEN v_item->>'helpful_votes' IS NULL THEN NULL
        ELSE (v_item->>'helpful_votes')::INTEGER
      END,
      v_item->>'variant',
      v_item->>'source_url',
      v_content_hash,
      NULLIF(v_item->>'raw_dataset_file_id', '')::UUID,
      COALESCE((v_item->>'is_sample')::BOOLEAN, FALSE),
      COALESCE(NULLIF(v_item->>'scraped_at', '')::TIMESTAMPTZ, NOW()),
      COALESCE(NULLIF(v_item->>'created_at', '')::TIMESTAMPTZ, NOW())
    )
    ON CONFLICT DO NOTHING
    RETURNING id INTO v_inserted_id;

    IF v_inserted_id IS NOT NULL THEN
      v_persisted_id := v_inserted_id;
      v_inserted := TRUE;
    ELSE
      v_inserted := FALSE;
      SELECT r.id
        INTO v_persisted_id
      FROM public.reviews r
      WHERE r.product_listing_id = p_product_listing_id
        AND (
          r.id = v_candidate_id
          OR (v_source_review_id IS NOT NULL AND r.source_review_id = v_source_review_id)
          OR r.content_hash = v_content_hash
        )
      ORDER BY
        (r.id = v_candidate_id) DESC,
        (v_source_review_id IS NOT NULL AND r.source_review_id = v_source_review_id) DESC,
        r.created_at ASC,
        r.id ASC
      LIMIT 1;

      IF v_persisted_id IS NULL THEN
        RAISE EXCEPTION 'Review upsert conflict could not be resolved for candidate %', v_candidate_id;
      END IF;
    END IF;

    RETURN QUERY SELECT v_candidate_id, v_persisted_id, v_inserted;
  END LOOP;
END;
$$;

REVOKE ALL ON FUNCTION public.upsert_reviews_idempotently(UUID, JSONB) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.upsert_reviews_idempotently(UUID, JSONB) TO service_role;
