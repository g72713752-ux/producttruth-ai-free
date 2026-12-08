import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { loadConfig, hasLiveAIConfig } from '../packages/config/dist/index.js';
import {
  AssistantAnswerSchema,
  buildAssistantSystemPrompt,
  OpenAICompatibleAIProvider,
  ProductIntelligencePipeline,
  PROMPT_VERSIONS,
  wrapUntrustedReviewPayload,
} from '../packages/ai-contracts/dist/index.js';
import { calculateTruthScore } from '../packages/scoring-engine/dist/index.js';

const config = loadConfig();
if (!hasLiveAIConfig(config)) {
  console.error('Live AI configuration missing in .env / environment.');
  process.exit(1);
}

const provider = new OpenAICompatibleAIProvider({
  providerId: config.AI_PROVIDER,
  apiKey: config.OPENAI_API_KEY,
  baseUrl: config.OPENAI_BASE_URL,
  model: config.AI_MODEL,
  timeoutMs: config.AI_REQUEST_TIMEOUT_MS,
});

const health = await provider.healthCheck();
console.log('AI Provider Health:', JSON.stringify(health));
if (!health.healthy) {
  process.exit(1);
}

const fixture = JSON.parse(
  readFileSync(resolve(process.cwd(), 'fixtures/amazon/sony-wh1000xm5-sample.json'), 'utf8'),
);
const sampleReviews = fixture.reviews.slice(0, 10).map((r) => ({
  id: r.reviewId,
  title: r.title,
  text: r.text,
  rating: r.rating,
  ratingScale: r.ratingScale,
  reviewDate: r.reviewDate,
  qualityClassification: 'QUALIFIED',
  qualityReasonCodes: [],
}));

const pipeline = new ProductIntelligencePipeline(provider);
const sentiments = await pipeline.runSentimentAnalysis(sampleReviews);
console.log(`Live AI Sentiment Count: ${sentiments.length}/${sampleReviews.length}`);
console.log('Sample Sentiment:', JSON.stringify(sentiments[0]));

const { reviewAspects, aspectSummaries } = await pipeline.runAspectExtraction(
  sampleReviews,
  'electronics',
);
console.log(
  `Live AI Extracted Aspects: ${reviewAspects.length} across ${aspectSummaries.length} categories`,
);
console.log('Top Aspect Summaries:', JSON.stringify(aspectSummaries.slice(0, 3)));

const sentimentMap = new Map(sentiments.map((s) => [s.reviewId, s]));
const score = calculateTruthScore({
  reviews: sampleReviews.map((r) => {
    const s = sentimentMap.get(r.id);
    return {
      reviewId: r.id,
      rating: r.rating,
      ratingScale: r.ratingScale,
      reviewDate: r.reviewDate,
      hasText: true,
      hasProvenance: true,
      qualityClassification: 'QUALIFIED',
      qualityScore: 85,
      sentiment: s
        ? {
            label: s.sentimentLabel,
            positiveProb: s.positiveProb,
            neutralProb: s.neutralProb,
            negativeProb: s.negativeProb,
            valid: true,
          }
        : undefined,
    };
  }),
  aspects: aspectSummaries,
  referenceDateIso: '2026-12-08T00:00:00.000Z',
});
console.log('Truth Score from Live AI:', JSON.stringify(score));

const assistantRes = await provider.generateStructured({
  taskType: 'ASSISTANT_RESPONSE',
  promptVersion: PROMPT_VERSIONS.ASSISTANT,
  systemInstruction: buildAssistantSystemPrompt(),
  userPayload: wrapUntrustedReviewPayload({
    question: 'How is the battery life and are there hinge or mic complaints?',
    truthScores: [score],
    aspectStats: aspectSummaries,
    evidenceReviews: sampleReviews.slice(0, 5).map((r) => ({
      reviewId: r.id,
      rating: r.rating,
      snippet: `${r.title}: ${r.text}`,
    })),
  }),
  schema: AssistantAnswerSchema,
});
console.log('Live AI Assistant Response:', JSON.stringify(assistantRes.data));
console.log('AI Executions Telemetry:', JSON.stringify(pipeline.executions));
