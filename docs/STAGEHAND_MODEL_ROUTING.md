# Stagehand Model Routing & Intelligence AI Separation

## 1. Strict Separation of Concerns

ProductTruth AI maintains two independent AI configurations:

1. **Product Intelligence AI (`AI_PROVIDER`, `AI_MODEL`, `OPENAI_BASE_URL`, `OPENAI_API_KEY`, `GEMINI_API_KEY`)**:
   - Used by `ProductIntelligencePipeline` in `@producttruth/ai-contracts` for review sentiment/aspect extraction, suspicious pattern scoring context, executive summaries, and grounded shopping assistant chat.
   - Configured in `.env` with TokenRouter (`https://api.tokenrouter.com/v1`, model `deepseek/deepseek-v4.1-flash-1017-free`) or `mock`.
2. **Stagehand Browser Agent AI (`STAGEHAND_MODEL_PROVIDER`, `STAGEHAND_MODEL_NAME`, `STAGEHAND_MODEL_API_KEY`, `STAGEHAND_MODEL_BASE_URL`)**:
   - Used solely by `apps/worker/src/stagehand/config/model.config.ts` when deterministic DOM selectors return 0 results and fallback extraction is needed.
   - Changing the intelligence LLM never alters browser automation behavior unless explicitly configured.

## 2. Custom Endpoint Support via Stagehand V4 `ClientLLM`

- When `STAGEHAND_MODEL_BASE_URL` is configured (or provider is `'tokenrouter'`), `buildStagehandModelConfig()` constructs an official V4 `ClientLLM` implementation (`generate({ prompt, schema, ... })`) calling the OpenAI-compatible `/chat/completions` endpoint with `json_schema` / structured JSON parsing.
- Standard Stagehand providers (`openai`, `anthropic`, `google`) pass `{ modelName, apiKey }` directly to `Stagehand.create`.
