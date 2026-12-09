import { Ratelimit } from '@upstash/ratelimit';
import { Redis } from '@upstash/redis';

const ephemeralCache = new Map<string, number>();

let cachedRedis: Redis | null = null;
let cachedRatelimit: Ratelimit | null = null;

export function hasUpstashRedisConfig(): boolean {
  const url = process.env.UPSTASH_REDIS_REST_URL ?? process.env.KV_REST_API_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN ?? process.env.KV_REST_API_TOKEN;
  return Boolean(url && token);
}

export function getRedis(): Redis {
  if (!hasUpstashRedisConfig()) {
    throw new Error(
      'UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN must be configured before using Upstash Redis.',
    );
  }
  if (!cachedRedis) {
    cachedRedis = Redis.fromEnv({
      enableAutoPipelining: true,
      retry: { retries: 3 },
      signal: () => AbortSignal.timeout(5000),
    });
  }
  return cachedRedis;
}

/**
 * Lazy Upstash Redis singleton following upstash-redis-js guidance.
 * Reading credentials via Redis.fromEnv() when first used prevents build-time
 * warnings when environment variables are injected only at runtime.
 */
export const redis = new Proxy({} as Redis, {
  get(_target, prop, receiver) {
    const client = getRedis();
    const value = Reflect.get(client, prop, receiver);
    return typeof value === 'function' ? value.bind(client) : value;
  },
});

export function getRatelimit(): Ratelimit {
  if (!cachedRatelimit) {
    cachedRatelimit = new Ratelimit({
      redis: getRedis(),
      limiter: Ratelimit.slidingWindow(10, '10 s'),
      prefix: 'producttruth:web:ratelimit',
      ephemeralCache,
      timeout: 1000,
    });
  }
  return cachedRatelimit;
}

export async function limitRequest(identifier: string, rate = 1) {
  return getRatelimit().limit(identifier, { rate });
}
