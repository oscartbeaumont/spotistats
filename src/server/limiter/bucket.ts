import type { ServiceLimit } from "./config";
import { MAX_PAUSE_MS } from "./config";
import { nextPacificMidnightMs } from "./pacific";

/**
 * The token bucket, daily budget and shared backoff, as pure functions.
 *
 * The Durable Object only owns persistence and the service identity: all of
 * the arithmetic lives here so it can be tested without the platform, and so
 * the reset-at-Pacific-midnight cases are ordinary unit tests.
 */

/** Where a call sits in the queue for a service's allowance. */
export type Priority = "interactive" | "sync" | "bulk";

export interface AcquireRequest {
  /**
   * What the call costs against a daily budget. Budget-less services ignore
   * it; a request costs one token either way.
   */
  readonly cost: number;
  readonly priority: Priority;
}

export type AcquireResult =
  | { readonly kind: "granted"; readonly grantedAtMs: number }
  | { readonly kind: "retry"; readonly retryAfterMs: number }
  | { readonly kind: "quota"; readonly quotaResetsAtMs: number };

export interface QuotaState {
  readonly spentUnits: number;
  /** The Pacific midnight the budget resets at. */
  readonly dayEndsAtMs: number;
}

export interface BucketState {
  /** Requests available now; fractional between refills. */
  readonly tokens: number;
  /** The instant the tokens were last brought up to date. */
  readonly updatedAtMs: number;
  /** A 429 pauses every caller for the service until this instant. */
  readonly pausedUntilMs: number;
  /** `null` for services that do not meter units. */
  readonly quota: QuotaState | null;
}

export interface AcquireOutcome {
  readonly state: BucketState;
  readonly result: AcquireResult;
}

/** A fresh bucket: a full burst available and a budget that is intact. */
export const initialBucketState = (
  limit: ServiceLimit,
  nowMs: number,
): BucketState => ({
  tokens: limit.burst,
  updatedAtMs: nowMs,
  pausedUntilMs: 0,
  quota:
    limit.dailyUnits === null
      ? null
      : { spentUnits: 0, dayEndsAtMs: nextPacificMidnightMs(nowMs) },
});

/**
 * Adds the tokens earned since the last update, capped at the burst.
 *
 * A clock that appears to go backwards (or a state written by an instance
 * with a larger burst) must not mint tokens, hence the zero floor and cap.
 */
export const refill = (
  state: BucketState,
  limit: ServiceLimit,
  nowMs: number,
): BucketState => {
  const elapsedMs = Math.max(0, nowMs - state.updatedAtMs);
  const earned = (elapsedMs / 1000) * limit.requestsPerSecond;

  return {
    ...state,
    tokens: Math.min(limit.burst, state.tokens + earned),
    updatedAtMs: Math.max(state.updatedAtMs, nowMs),
  };
};

/**
 * Rolls the budget when Pacific midnight has passed.
 *
 * The reset is lazy rather than scheduled: a service that is idle overnight
 * should not need an alarm to be given its quota back.
 */
const rollQuota = (quota: QuotaState, nowMs: number): QuotaState =>
  nowMs < quota.dayEndsAtMs
    ? quota
    : { spentUnits: 0, dayEndsAtMs: nextPacificMidnightMs(nowMs) };

/**
 * Grants a call, or says how long until one would fit.
 *
 * The quota is checked before the bucket so an exhausted budget does not burn
 * a request token, and the 429 pause is checked before both: a paused service
 * refuses immediately whatever its budget says.
 */
export const acquire = (
  state: BucketState,
  limit: ServiceLimit,
  nowMs: number,
  request: AcquireRequest,
): AcquireOutcome => {
  const refilled = refill(state, limit, nowMs);
  // A stored bucket may predate a service gaining a budget; start it at full
  // rather than granting an unmetered day.
  const startingQuota =
    refilled.quota ??
    (limit.dailyUnits === null
      ? null
      : { spentUnits: 0, dayEndsAtMs: nextPacificMidnightMs(nowMs) });
  const quota =
    startingQuota === null ? null : rollQuota(startingQuota, nowMs);
  const current: BucketState = { ...refilled, quota };

  const pauseRemainingMs = current.pausedUntilMs - nowMs;

  if (pauseRemainingMs > 0) {
    return {
      state: current,
      result: { kind: "retry", retryAfterMs: pauseRemainingMs },
    };
  }

  // A malformed cost fails closed: it is charged as the whole day's budget, so
  // a caller bug cannot leave a metered service effectively free.
  const costUnits =
    Number.isFinite(request.cost) && request.cost > 0
      ? request.cost
      : (limit.dailyUnits ?? 0);

  if (quota !== null && limit.dailyUnits !== null) {
    const remainingUnits = limit.dailyUnits - quota.spentUnits;
    // Interactive calls may dip into the reserve; everything else may not,
    // so a bulk transfer cannot leave the app unable to render a page.
    const allowance =
      request.priority === "interactive"
        ? remainingUnits
        : remainingUnits - limit.interactiveReserveUnits;

    if (costUnits > allowance) {
      return {
        state: current,
        result: { kind: "quota", quotaResetsAtMs: quota.dayEndsAtMs },
      };
    }
  }

  if (current.tokens >= 1) {
    return {
      state: {
        ...current,
        tokens: current.tokens - 1,
        quota:
          quota === null
            ? null
            : { ...quota, spentUnits: quota.spentUnits + costUnits },
      },
      result: { kind: "granted", grantedAtMs: nowMs },
    };
  }

  // Round up so the waiter never wakes a fraction of a millisecond early and
  // burns an acquire on an empty bucket.
  const retryAfterMs = Math.max(
    1,
    Math.ceil(((1 - current.tokens) / limit.requestsPerSecond) * 1000),
  );

  return { state: current, result: { kind: "retry", retryAfterMs } };
};

/**
 * Pauses every caller for the service, as a 429 instructs.
 *
 * The pause is clamped to `MAX_PAUSE_MS` and never shortened: two callers
 * reporting overlapping limits leave the service paused until the later one.
 */
export const report429 = (
  state: BucketState,
  limit: ServiceLimit,
  nowMs: number,
  retryAfterMs: number,
): BucketState => {
  const refilled = refill(state, limit, nowMs);
  const requestedPauseMs = Number.isFinite(retryAfterMs)
    ? Math.min(Math.max(retryAfterMs, 0), MAX_PAUSE_MS)
    : 0;

  return {
    ...refilled,
    pausedUntilMs: Math.max(refilled.pausedUntilMs, nowMs + requestedPauseMs),
  };
};