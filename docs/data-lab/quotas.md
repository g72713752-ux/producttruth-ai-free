# Data Lab Quotas & Modes

- **Mode 1 (`sample`)**: Uses `fixtures/` sample datasets; always available without credentials or quota deductions.
- **Mode 2 (`standard`)**: Free live scraping governed by server-enforced defaults (`20` reviews/product, `2` products/day, `1` concurrent job, `40` daily reviews) and global daily USD cap (`DAILY_GLOBAL_SCRAPE_BUDGET_USD`).
- **Mode 3 (`byok`)**: User-supplied Apify token encrypted via AES-256-GCM (`CREDENTIALS_ENCRYPTION_KEY`); returns `503 BYOK_ENCRYPTION_KEY_UNCONFIGURED` if encryption key is absent.
