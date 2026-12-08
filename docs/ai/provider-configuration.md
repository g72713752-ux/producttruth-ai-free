# AI Provider Configuration

`AIProvider` (`packages/ai-contracts`) supports:

- `mock`: `MockAIProvider` (deterministic, zero external keys required)
- `tokenrouter` / `openai`: `OpenAICompatibleAIProvider` (`OPENAI_API_KEY`, `OPENAI_BASE_URL`, `AI_MODEL`, e.g. `https://api.tokenrouter.com/v1` with `deepseek/deepseek-v4.1-flash-1017-free`)
- `gemini`: `GeminiAIProvider` (`GEMINI_API_KEY`, `AI_MODEL`)

All untrusted review payloads are wrapped in `<UNTRUSTED_REVIEW_DATA>` boundaries, and every AI response is validated with Zod (`SentimentClassificationOutputSchema`, `AspectExtractionOutputSchema`, `AssistantAnswerSchema`) before persistence.
