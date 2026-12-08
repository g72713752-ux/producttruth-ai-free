-- ProductTruth AI — Initial Seed Data (Configuration & Sample Markers)

INSERT INTO public.system_settings (key, value_json, description)
VALUES
  ('scraping.kill_switch', '{"enabled": false, "reason": null}'::jsonb, 'Global scraping kill switch'),
  ('scraping.daily_global_budget_usd', '{"limit": 10.00}'::jsonb, 'Daily global Apify spend cap in USD'),
  ('quotas.free_tier', '{"reviewsPerProduct": 20, "productsPerDay": 2, "concurrentJobs": 1, "dailyReviews": 40}'::jsonb, 'Default free live scraping quota limits')
ON CONFLICT (key) DO NOTHING;

INSERT INTO public.provider_configs (provider_type, provider_name, enabled, config_json)
VALUES
  ('scraping', 'fixture', TRUE, '{"mode": "sample-only"}'::jsonb),
  ('scraping', 'apify', FALSE, '{"actorVersion": "unconfigured"}'::jsonb),
  ('ai', 'mock', TRUE, '{"deterministic": true}'::jsonb),
  ('ai', 'openai', FALSE, '{"model": "gpt-4o-mini"}'::jsonb)
ON CONFLICT (provider_type, provider_name) DO NOTHING;
