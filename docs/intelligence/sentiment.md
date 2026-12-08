# Sentiment Analysis

`ProductIntelligencePipeline.runSentimentAnalysis` classifies non-invalid reviews into `POSITIVE`, `NEGATIVE`, `NEUTRAL`, `MIXED`, or `UNCERTAIN` using `AIProvider.generateStructured` and validates every item against `SentimentClassificationOutputSchema`.
