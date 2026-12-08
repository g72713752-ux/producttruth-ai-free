# Apify Scraping Integration

`ApifyScrapingProvider` implements `ScrapingProvider` (`packages/scraping-contracts`) using `ApifyClient`, `ApifyActorRunner`, `ApifyRunMonitor`, `ApifyDatasetReader`, `ApifyWebhookHandler`, `ApifyUsageTracker`, and `ApifyErrorMapper`.

## Server Environment Configuration

```env
SCRAPING_PROVIDER=apify
APIFY_API_TOKEN=
APIFY_AMAZON_ACTOR_ID=
APIFY_FLIPKART_ACTOR_ID=
APIFY_WEBHOOK_SECRET=
```

Actor IDs are never hardcoded; `ActorConfigRegistry` binds marketplace configurations strictly from server configuration.
