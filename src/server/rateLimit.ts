/**
 * A per-address rate limiter for the two endpoints ARCHITECTURE §10 names:
 * starting an OAuth sign-in and checking username availability.
 *
 * The Worker is deployed with several isolates, so this counts per isolate: it
 * stops a script hammering one colo, and the platform's own rate-limit binding
 * (P0.4) is the layer that makes the limit global. Keeping the decision here,
 * behind `RateLimiter`, lets that binding replace it without touching a
 * handler and lets the tests drive the clock.
 */

export interface RateLimitDecision {
  readonly allowed: boolean;
  /** How long until this key's window resets; 0 while allowed. */
  readonly retryAfterMs: number;
}

export interface RateLimiter {
  /** Records one attempt for `key` and says whether it may proceed. */
  readonly check: (key: string) => RateLimitDecision;
}

export interface RateLimitOptions {
  /** Attempts permitted per window. */
  readonly limit: number;
  readonly windowMs: number;
  /** Injectable for tests; production uses the wall clock. */
  readonly now?: () => number;
}

/**
 * Expired keys are dropped when the map grows, not on every check: the sweep
 * costs a pass over the map, so it runs rarely, and a fixed ceiling keeps a
 * spray of forged addresses from growing it without bound.
 */
const sweepThreshold = 2_048;

export const createRateLimiter = ({
  limit,
  windowMs,
  now = () => Date.now(),
}: RateLimitOptions): RateLimiter => {
  const windows = new Map<string, { count: number; resetAt: number }>();

  const sweep = (at: number) => {
    for (const [key, window] of windows) {
      if (window.resetAt <= at) windows.delete(key);
    }
  };

  const check = (key: string): RateLimitDecision => {
    const at = now();
    const window = windows.get(key);

    if (window === undefined || at >= window.resetAt) {
      if (windows.size >= sweepThreshold) sweep(at);

      windows.set(key, { count: 1, resetAt: at + windowMs });

      return { allowed: true, retryAfterMs: 0 };
    }

    if (window.count >= limit) {
      return { allowed: false, retryAfterMs: window.resetAt - at };
    }

    window.count += 1;

    return { allowed: true, retryAfterMs: 0 };
  };

  return { check };
};

/** `GET /api/usernames/:name/available`: 20 a minute per address. */
export const usernameLookupRateLimit = { limit: 20, windowMs: 60_000 } as const;