import type {
  AgentTurnRequest,
  AgentTurnResponse,
  AIProvider,
  AIProviderHealth,
  StructuredAIRequest,
  StructuredAIResult,
} from '../index.js';
import type { SentimentLabel } from '@producttruth/shared-contracts';

interface InputReviewItem {
  reviewId: string;
  title?: string;
  text?: string;
  rating?: number;
  ratingScale?: number;
}

const ASPECT_KEYWORDS: Readonly<Record<string, string[]>> = {
  battery: ['battery', 'backup', 'hours', 'endurance', 'drain', 'screen-on'],
  camera: ['camera', 'photos', 'night', 'daylight', 'selfie', 'portraits', 'video'],
  display: ['display', 'screen', 'amoled', 'brightness', '120hz', 'hdr', 'bezels'],
  performance: ['performance', 'lag', 'snappy', 'smooth', 'frame', 'throttling', 'fast'],
  audio: ['audio', 'sound', 'bass', 'vocals', 'anc', 'noise cancellation', 'speakers', 'eq'],
  build_quality: ['build', 'plastic', 'hinge', 'finish', 'frame', 'zipper', 'case', 'haptics'],
  durability: ['durability', 'months', 'scratches', 'creaks', 'broken', 'stopped'],
  connectivity: ['bluetooth', 'multipoint', '5g', 'signal', 'pairing', 'dropouts', 'volte'],
  charging: ['charging', 'charger', 'usb-c', 'pd', 'adapter'],
  heating: ['heat', 'heating', 'warm', 'sweat', 'thermal'],
  comfort: ['comfortable', 'comfort', 'earcups', 'earpads', 'clamp', 'glasses', 'fatigue'],
  microphone: ['mic', 'microphone', 'calls', 'zoom', 'voice'],
  fit: ['fit', 'sizing', 'tight', 'loose'],
  fabric: ['fabric', 'cotton', 'material', 'soft'],
  stitching: ['stitching', 'seams', 'thread'],
  size_accuracy: ['size', 'true to size', 'runs small', 'runs large'],
  efficiency: ['efficiency', 'power', 'energy'],
  noise: ['noise', 'quiet', 'loud', 'hum'],
  maintenance: ['clean', 'maintenance', 'filter'],
  reliability: ['reliability', 'reliable', 'support'],
  quality: ['quality', 'finish'],
  usability: ['touch', 'controls', 'ui', 'software', 'easy'],
  value: ['value', 'price', 'worth', 'budget', 'sale'],
  support: ['support', 'warranty', 'service'],
};

const POS_TERMS = [
  'great',
  'outstanding',
  'impressive',
  'excellent',
  'best',
  'superb',
  'crisp',
  'smooth',
  'clean',
  'reliable',
  'comfortable',
  'solid',
  'bright',
  'fast',
  'natural',
  'worth',
  'good',
];

const NEG_TERMS = [
  'fragile',
  'creaks',
  'drops',
  'stopped',
  'disappointing',
  'warm',
  'heat',
  'heats',
  'glitches',
  'snags',
  'scratches',
  'missing',
  'drain',
  'noise',
  'throttling',
  'flickers',
  'terrible',
  'worst',
  'broken',
  'awful',
  'bad',
  'weak',
];

function extractUntrustedPayload(userPayload: string): unknown {
  const startTag = '<UNTRUSTED_REVIEW_DATA>';
  const endTag = '</UNTRUSTED_REVIEW_DATA>';
  const startIdx = userPayload.lastIndexOf(startTag);
  const endIdx = userPayload.lastIndexOf(endTag);
  const rawJson =
    startIdx !== -1 && endIdx !== -1 && endIdx > startIdx
      ? userPayload.slice(startIdx + startTag.length, endIdx).trim()
      : userPayload;
  try {
    return JSON.parse(rawJson);
  } catch {
    return {};
  }
}

function extractLeadingJsonObject(content: string): Record<string, unknown> {
  const start = content.indexOf('{');
  if (start < 0) return {};
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let index = start; index < content.length; index++) {
    const char = content[index]!;
    if (inString) {
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') {
      inString = true;
      continue;
    }
    if (char === '{') depth++;
    else if (char === '}') {
      depth--;
      if (depth === 0) {
        try {
          const parsed = JSON.parse(content.slice(start, index + 1)) as unknown;
          return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
            ? (parsed as Record<string, unknown>)
            : {};
        } catch {
          return {};
        }
      }
    }
  }
  return {};
}

function classifySentimentFromText(item: InputReviewItem): {
  sentimentLabel: SentimentLabel;
  positiveProb: number;
  neutralProb: number;
  negativeProb: number;
  confidence: number;
} {
  const combined = `${item.title ?? ''} ${item.text ?? ''}`.toLowerCase();
  const posHits = POS_TERMS.filter((w) => combined.includes(w)).length;
  const negHits = NEG_TERMS.filter((w) => combined.includes(w)).length;

  if (!combined.trim()) {
    return {
      sentimentLabel: 'UNCERTAIN',
      positiveProb: 0.33,
      neutralProb: 0.34,
      negativeProb: 0.33,
      confidence: 0.3,
    };
  }

  if (posHits > 0 && negHits > 0) {
    return {
      sentimentLabel: 'MIXED',
      positiveProb: 0.45,
      neutralProb: 0.15,
      negativeProb: 0.4,
      confidence: 0.78,
    };
  }

  if (posHits > negHits) {
    return {
      sentimentLabel: 'POSITIVE',
      positiveProb: 0.85,
      neutralProb: 0.1,
      negativeProb: 0.05,
      confidence: 0.84,
    };
  }

  if (negHits > posHits) {
    return {
      sentimentLabel: 'NEGATIVE',
      positiveProb: 0.06,
      neutralProb: 0.1,
      negativeProb: 0.84,
      confidence: 0.83,
    };
  }

  if (
    typeof item.rating === 'number' &&
    typeof item.ratingScale === 'number' &&
    item.ratingScale > 0
  ) {
    const ratio = item.rating / item.ratingScale;
    if (ratio >= 0.8) {
      return {
        sentimentLabel: 'POSITIVE',
        positiveProb: 0.72,
        neutralProb: 0.2,
        negativeProb: 0.08,
        confidence: 0.68,
      };
    }
    if (ratio <= 0.4) {
      return {
        sentimentLabel: 'NEGATIVE',
        positiveProb: 0.08,
        neutralProb: 0.2,
        negativeProb: 0.72,
        confidence: 0.68,
      };
    }
  }

  return {
    sentimentLabel: 'NEUTRAL',
    positiveProb: 0.25,
    neutralProb: 0.55,
    negativeProb: 0.2,
    confidence: 0.65,
  };
}

export class MockAIProvider implements AIProvider {
  readonly providerId = 'mock';
  private readonly model = 'mock-deterministic-v1';

  async generateStructured<T>(request: StructuredAIRequest<T>): Promise<StructuredAIResult<T>> {
    const start = Date.now();
    const payload = extractUntrustedPayload(request.userPayload) as Record<string, unknown>;
    let rawOutput: unknown;

    if (request.taskType === 'SENTIMENT_CLASSIFICATION') {
      const reviews = Array.isArray(payload.reviews) ? (payload.reviews as InputReviewItem[]) : [];
      rawOutput = {
        items: reviews.map((review) => ({
          reviewId: review.reviewId,
          ...classifySentimentFromText(review),
        })),
      };
    } else if (request.taskType === 'ASPECT_EXTRACTION') {
      const reviews = Array.isArray(payload.reviews) ? (payload.reviews as InputReviewItem[]) : [];
      const allowedAspects = Array.isArray(payload.taxonomy)
        ? (payload.taxonomy as string[])
        : Object.keys(ASPECT_KEYWORDS);

      rawOutput = {
        items: reviews.map((review) => {
          const fullText = `${review.title ?? ''}. ${review.text ?? ''}`.trim();
          const lower = fullText.toLowerCase();
          const extracted: Array<{
            normalizedAspect: string;
            originalWording: string;
            sentimentLabel: SentimentLabel;
            evidenceSnippet: string;
            confidence: number;
          }> = [];

          for (const aspect of allowedAspects) {
            const keywords = ASPECT_KEYWORDS[aspect] ?? [aspect];
            const matchedKeyword = keywords.find((kw) => lower.includes(kw));
            if (matchedKeyword) {
              const sentence =
                fullText
                  .split(/[.!?]+/)
                  .find((s) => s.toLowerCase().includes(matchedKeyword))
                  ?.trim() ?? fullText.slice(0, 180);

              const sentiment = classifySentimentFromText({
                reviewId: review.reviewId,
                text: sentence,
                rating: review.rating,
                ratingScale: review.ratingScale,
              });

              extracted.push({
                normalizedAspect: aspect,
                originalWording: matchedKeyword,
                sentimentLabel: sentiment.sentimentLabel,
                evidenceSnippet: sentence.slice(0, 240) || fullText.slice(0, 240),
                confidence: sentiment.confidence,
              });
            }
          }

          return {
            reviewId: review.reviewId,
            aspects: extracted,
          };
        }),
      };
    } else if (request.taskType === 'ASSISTANT_RESPONSE') {
      const question = typeof payload.question === 'string' ? payload.question : '';
      const evidenceReviews = Array.isArray(payload.evidenceReviews)
        ? (payload.evidenceReviews as Array<{ reviewId: string; snippet: string; rating?: number }>)
        : [];
      const requestMeta = extractLeadingJsonObject(request.userPayload);
      const conversational =
        (requestMeta.conversationMode ?? payload.conversationMode) === 'conversational';

      if (conversational) {
        rawOutput = {
          answer: 'Hello! How can I help you with EMPIRIC today?',
          insufficientEvidence: false,
          citedReviewIds: [],
          keyTakeaways: [],
        };
      } else if (evidenceReviews.length === 0) {
        rawOutput = {
          answer:
            'There is insufficient stored review evidence for this product to answer your question reliably.',
          insufficientEvidence: true,
          citedReviewIds: [],
          keyTakeaways: ['No matching qualified review evidence found in stored dataset.'],
        };
      } else {
        const citedIds = evidenceReviews.slice(0, 4).map((r) => r.reviewId);
        const snippets = evidenceReviews
          .slice(0, 3)
          .map((r) => `[${r.reviewId}] ${r.snippet}`)
          .join(' | ');
        rawOutput = {
          answer: `Based on ${evidenceReviews.length} retrieved stored reviews addressing "${question}", customers report: ${snippets}`,
          insufficientEvidence: false,
          citedReviewIds: citedIds,
          keyTakeaways: evidenceReviews.slice(0, 3).map((r) => r.snippet),
        };
      }
    } else {
      rawOutput = {
        suspicionLevel: 'LOW_SUSPICION',
        patternsDetected: [],
      };
    }

    const validated = request.schema.parse(rawOutput);

    return {
      providerId: this.providerId,
      model: this.model,
      promptVersion: request.promptVersion,
      taskType: request.taskType,
      data: validated,
      durationMs: Math.max(1, Date.now() - start),
      tokenUsage: {
        inputTokens: Math.ceil(request.userPayload.length / 4),
        outputTokens: Math.ceil(JSON.stringify(validated).length / 4),
        totalTokens:
          Math.ceil(request.userPayload.length / 4) +
          Math.ceil(JSON.stringify(validated).length / 4),
      },
      estimatedCostUsd: 0,
      validationStatus: 'VALID',
    };
  }

  async generateAgentTurn(request: AgentTurnRequest): Promise<AgentTurnResponse> {
    const start = Date.now();
    const userMessage = request.messages.filter((message) => message.role === 'user').at(-1);
    const userContent = userMessage?.content ?? '';
    const payload = extractUntrustedPayload(userContent) as Record<string, unknown>;
    const requestMeta = extractLeadingJsonObject(userContent);
    const question =
      typeof requestMeta.question === 'string'
        ? requestMeta.question
        : typeof payload.question === 'string'
          ? payload.question
          : '';
    const toolNames = new Set(request.tools.map((tool) => tool.function.name));
    const usedTools = new Set(
      request.messages
        .filter((message) => message.role === 'tool' && message.name)
        .map((message) => message.name!),
    );
    let toolCalls: AgentTurnResponse['toolCalls'] = [];

    if (toolNames.has('memory') && !usedTools.has('memory') && /\bremember\b/i.test(question)) {
      const preference = question
        .replace(/^.*?\bremember\s+/i, '')
        .replace(/^i\s+/i, '')
        .replace(/[.!?]+$/, '')
        .trim();
      toolCalls = [
        {
          id: 'mock-memory-write',
          type: 'function',
          function: {
            name: 'memory',
            arguments: JSON.stringify({
              target: 'user',
              action: 'add',
              content: `Prefers ${preference.replace(/^prefer\s+/i, '')}`,
            }),
          },
        },
      ];
    } else if (
      toolNames.has('session_search') &&
      !usedTools.has('session_search') &&
      /\bsearch\b/i.test(question)
    ) {
      toolCalls = [
        {
          id: 'mock-session-search',
          type: 'function',
          function: {
            name: 'session_search',
            arguments: JSON.stringify({
              query: question.match(/USB-C/i)?.[0] ?? question,
              limit: 6,
            }),
          },
        },
      ];
    }

    const evidenceReviews = Array.isArray(payload.evidenceReviews)
      ? (payload.evidenceReviews as Array<{ reviewId: string; snippet: string }>)
      : [];
    const conversational =
      (requestMeta.conversationMode ?? payload.conversationMode) === 'conversational';
    const content = toolCalls.length
      ? null
      : JSON.stringify({
          answer: conversational
            ? 'Hello! How can I help you with EMPIRIC today?'
            : evidenceReviews.length > 0
              ? `Based on ${evidenceReviews.length} retrieved stored reviews, customers report: ${evidenceReviews
                  .slice(0, 3)
                  .map((review) => review.snippet)
                  .join(' | ')}`
              : 'There is insufficient stored review evidence to answer this question reliably.',
          insufficientEvidence: conversational ? false : evidenceReviews.length === 0,
          citedReviewIds: [],
          keyTakeaways: evidenceReviews.slice(0, 3).map((review) => review.snippet),
        });

    if (content) request.onContentDelta?.(content);

    return {
      providerId: this.providerId,
      model: this.model,
      content,
      toolCalls,
      durationMs: Math.max(1, Date.now() - start),
      tokenUsage: {
        inputTokens: Math.ceil(JSON.stringify(request.messages).length / 4),
        outputTokens: Math.ceil((content ?? JSON.stringify(toolCalls)).length / 4),
        totalTokens:
          Math.ceil(JSON.stringify(request.messages).length / 4) +
          Math.ceil((content ?? JSON.stringify(toolCalls)).length / 4),
      },
      estimatedCostUsd: 0,
    };
  }

  async healthCheck(): Promise<AIProviderHealth> {
    return {
      providerId: this.providerId,
      healthy: true,
      mode: 'mock',
      message: 'MockAIProvider deterministic engine ready',
      checkedAt: new Date().toISOString(),
    };
  }
}
