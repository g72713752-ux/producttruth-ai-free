import { createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import type { Marketplace } from '@producttruth/shared-contracts';
import type { ScrapingRunState } from '../index.js';

export interface ApprovedActorConfig {
  marketplace: Marketplace;
  actorId: string;
  qualifiedVersion: string;
  maxItemsPerRun: number;
  buildActorInput: (params: {
    canonicalUrl: string;
    externalProductId: string;
    countryCode: string;
    maxReviews: number;
  }) => Record<string, unknown>;
}

export class ActorConfigRegistry {
  private readonly configs = new Map<Marketplace, ApprovedActorConfig>();

  register(config: ApprovedActorConfig): void {
    if (!config.actorId.trim()) {
      throw new Error(`Cannot register actor for ${config.marketplace}: actorId is empty`);
    }
    this.configs.set(config.marketplace, config);
  }

  get(marketplace: Marketplace): ApprovedActorConfig {
    const config = this.configs.get(marketplace);
    if (!config) {
      throw new Error(
        `No qualified Apify Actor configured for marketplace "${marketplace}". Set APIFY_${marketplace.toUpperCase()}_ACTOR_ID in server configuration.`,
      );
    }
    return config;
  }

  has(marketplace: Marketplace): boolean {
    return this.configs.has(marketplace);
  }

  listAll(): ApprovedActorConfig[] {
    return Array.from(this.configs.values());
  }
}

export class ApifyErrorMapper {
  static mapError(error: unknown): {
    code: string;
    message: string;
    retryable: boolean;
  } {
    const rawMsg = error instanceof Error ? error.message : String(error);
    const lower = rawMsg.toLowerCase();

    if (
      lower.includes('401') ||
      lower.includes('unauthorized') ||
      lower.includes('invalid token')
    ) {
      return {
        code: 'APIFY_AUTH_FAILED',
        message: 'Apify API authentication failed. Verify server Apify token configuration.',
        retryable: false,
      };
    }
    if (lower.includes('402') || lower.includes('quota') || lower.includes('usage limit')) {
      return {
        code: 'APIFY_QUOTA_EXCEEDED',
        message: 'Apify account usage or budget limit reached.',
        retryable: false,
      };
    }
    if (lower.includes('429') || lower.includes('rate limit')) {
      return {
        code: 'APIFY_RATE_LIMITED',
        message: 'Apify API rate limit hit; eligible for backoff retry.',
        retryable: true,
      };
    }
    if (lower.includes('timeout') || lower.includes('timed out') || lower.includes('econnreset')) {
      return {
        code: 'APIFY_TRANSIENT_TIMEOUT',
        message: 'Transient network or timeout error communicating with Apify.',
        retryable: true,
      };
    }

    return {
      code: 'APIFY_EXECUTION_ERROR',
      message: 'Apify Actor execution failed.',
      retryable: false,
    };
  }

  static mapActorStatus(status: string): ScrapingRunState {
    switch (status.toUpperCase()) {
      case 'READY':
        return 'READY';
      case 'RUNNING':
        return 'RUNNING';
      case 'SUCCEEDED':
        return 'SUCCEEDED';
      case 'TIMED-OUT':
      case 'TIMED_OUT':
        return 'TIMED_OUT';
      case 'ABORTING':
      case 'ABORTED':
        return 'ABORTED';
      default:
        return 'FAILED';
    }
  }
}

export const ApifyWebhookPayloadSchema = z.object({
  eventType: z.enum([
    'ACTOR.RUN.SUCCEEDED',
    'ACTOR.RUN.FAILED',
    'ACTOR.RUN.ABORTED',
    'ACTOR.RUN.TIMED_OUT',
  ]),
  eventData: z.object({
    actorId: z.string().min(1),
    actorRunId: z.string().min(1),
  }),
  resource: z.object({
    id: z.string().min(1),
    actId: z.string().min(1),
    status: z.string().min(1),
    defaultDatasetId: z.string().optional(),
    startedAt: z.string().optional(),
    finishedAt: z.string().optional(),
    usageTotalUsd: z.number().optional(),
  }),
});

export type ApifyWebhookPayload = z.infer<typeof ApifyWebhookPayloadSchema>;

export class ApifyWebhookHandler {
  static verifySignature(params: {
    providedSecretHeader: string | undefined;
    expectedSecret: string;
    rawBody?: string;
    hmacHeader?: string;
  }): boolean {
    if (!params.expectedSecret) {
      return false;
    }

    if (params.providedSecretHeader) {
      const a = Buffer.from(params.providedSecretHeader, 'utf8');
      const b = Buffer.from(params.expectedSecret, 'utf8');
      if (a.length === b.length && timingSafeEqual(a, b)) {
        return true;
      }
    }

    if (params.rawBody && params.hmacHeader) {
      const digest = createHmac('sha256', params.expectedSecret)
        .update(params.rawBody)
        .digest('hex');
      const a = Buffer.from(params.hmacHeader, 'utf8');
      const b = Buffer.from(digest, 'utf8');
      return a.length === b.length && timingSafeEqual(a, b);
    }

    return false;
  }

  static parseAndValidate(payload: unknown): ApifyWebhookPayload {
    return ApifyWebhookPayloadSchema.parse(payload);
  }
}

export class ApifyUsageTracker {
  static estimateRunCostUsd(maxReviews: number): number {
    // Conservative estimation only; never labeled as actual charge
    return Math.round((0.002 + maxReviews * 0.0005) * 10000) / 10000;
  }
}
