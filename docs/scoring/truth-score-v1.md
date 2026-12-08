# Deterministic Truth Score (`v1.0.0`)

Formula (`packages/scoring-engine`):

- **Customer Experience (35%)**: `0.60 * starScore + 0.40 * textSentimentScore` with Bayesian smoothing (`m = 5`, prior = `50`).
- **Aspect Satisfaction (25%)**: Support-weighted aspect scores (`min(1, mentions / 5)` damping).
- **Experience Consistency (15%)**: `100 * (1 - stdDev / 50)` across rated qualified reviews.
- **Recent Experience (15%)**: Explicit `90`-day window; requires `>= 5` recent reviews, otherwise `null`.
- **Review Evidence Quality (10%)**: Blends average quality score (60%), non-duplicate ratio (20%), and non-suspicious ratio (20%).

Eligibility thresholds: `< 10` qualified reviews = `INELIGIBLE` (`truthScore = null`); `10–19` = `PRELIMINARY` (`LOW_VOLUME` warning); `20+` = `ELIGIBLE`. Unavailable components are excluded and available weights are renormalized. Confidence (`0–100`) is computed strictly deterministically from volume, quality, completeness, recency, and integrity.
