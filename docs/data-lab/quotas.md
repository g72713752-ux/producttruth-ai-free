# Data Lab Quotas & Modes

- **Mode 1 (`sample`)**: Uses `fixtures/` sample datasets; always available without credentials or quota deductions.
- **Mode 2 (`standard`)**: Free live scraping has **no per-product or daily review cap**. It remains governed by server-enforced product/concurrency defaults (`2` products/day, `1` concurrent job), kill switch, and global daily USD cap (`DAILY_GLOBAL_SCRAPE_BUDGET_USD`).
- **Mode 3 (`byok`)**: User-supplied Apify token encrypted via AES-256-GCM (`CREDENTIALS_ENCRYPTION_KEY`); returns `503 BYOK_ENCRYPTION_KEY_UNCONFIGURED` if encryption key is absent.
