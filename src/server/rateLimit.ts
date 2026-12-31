import type { RateLimitHook } from '../shared/types.js';

export interface MemoryRateLimiterOptions {
  /** Maximum allowed uploads per key within `windowMs`. */
  maxUploadsPerKey: number;
  /** Sliding window duration in milliseconds. */
  windowMs: number;
}

/**
 * Simple sliding-window in-memory rate limiter hook for single-instance deployments.
 * For multi-instance / serverless production apps, plug in Redis / Upstash via `rateLimit`.
 */
export function createMemoryRateLimiter(
  options: MemoryRateLimiterOptions,
): RateLimitHook<unknown> {
  const { maxUploadsPerKey, windowMs } = options;
  if (!Number.isInteger(maxUploadsPerKey) || maxUploadsPerKey < 1) {
    throw new RangeError('maxUploadsPerKey must be a positive integer.');
  }
  if (!Number.isFinite(windowMs) || windowMs <= 0) {
    throw new RangeError('windowMs must be a positive number.');
  }

  const hits = new Map<string, number[]>();
  let ops = 0;

  function prune(now: number): void {
    const cutoff = now - windowMs;
    for (const [k, timestamps] of hits) {
      const kept = timestamps.filter((t) => t > cutoff);
      if (kept.length === 0) {
        hits.delete(k);
      } else {
        hits.set(k, kept);
      }
    }
  }

  return (key: string) => {
    const now = Date.now();
    const cutoff = now - windowMs;

    if (++ops % 256 === 0) {
      prune(now);
    }

    const bucketKey = key || 'global';
    const existing = hits.get(bucketKey);
    const active = existing ? existing.filter((t) => t > cutoff) : [];

    if (active.length >= maxUploadsPerKey) {
      const oldest = active[0] ?? now;
      const retryAfterSeconds = Math.max(1, Math.ceil((oldest + windowMs - now) / 1000));
      hits.set(bucketKey, active);
      return { allowed: false, retryAfterSeconds };
    }

    active.push(now);
    hits.set(bucketKey, active);
    return { allowed: true };
  };
}
