ALTER TABLE public.product_insights
  DROP CONSTRAINT IF EXISTS product_insights_insight_type_check;

ALTER TABLE public.product_insights
  ADD CONSTRAINT product_insights_insight_type_check
  CHECK (
    insight_type IN (
      'STRENGTH',
      'WEAKNESS',
      'TREND',
      'SUSPICIOUS_ACTIVITY',
      'RECOMMENDATION',
      'FEATURE_REQUEST'
    )
  );
