import { describe, expect, it } from "vitest";

import {
  acquire,
  type AcquireRequest,
  type BucketState,
  initialBucketState,
  report429,
} from "./bucket";
import { SERVICE_LIMITS } from "./config";

/** 2026-12-08 04:00 in Los Angeles, safely away from a DST change. */
const T0 = Date.parse("2026-12-08T12:00:00Z");
const DEC_9_MIDNIGHT = Date.parse("2026-12-09T08:00:00Z");

const spotify = SERVICE_LIMITS.spotify;
const youtube = SERVICE_LIMITS["youtube-music"];

const sync: AcquireRequest = { cost: 1, priority: "sync" };
const interactive = (cost = 1): AcquireRequest => ({
  cost,
  priority: "interactive",
});

/** Spends one granted call and fails the test if the bucket refuses. */
const spend = (
  state: BucketState,
  nowMs: number,
  request: AcquireRequest = sync,
): BucketState => {
  const outcome = acquire(state, spotify, nowMs, request);

  expect(outcome.result.kind).toBe("granted");

  return outcome.state;
};

const youtubeWithSpent = (spentUnits: number): BucketState => {
  const state = initialBucketState(youtube, T0);

  if (state.quota === null) throw new Error("YouTube must have a quota");

  return { ...state, quota: { ...state.quota, spentUnits } };
};

describe("refill", () => {
  it("adds tokens continuously at the configured rate", () => {
    const empty: BucketState = {
      ...initialBucketState(spotify, T0),
      tokens: 0,
    };

    const outcome = acquire(empty, spotify, T0 + 125, sync);

    expect(outcome.result).toEqual({ kind: "granted", grantedAtMs: T0 + 125 });
  });

  it("reports the wait when the bucket is empty", () => {
    const empty: BucketState = { ...initialBucketState(spotify, T0), tokens: 0 };

    expect(acquire(empty, spotify, T0, sync).result).toEqual({
      kind: "retry",
      retryAfterMs: 125,
    });
  });

  it("rounds a partial refill up to the next whole millisecond", () => {
    const half: BucketState = {
      ...initialBucketState(spotify, T0),
      tokens: 0.5,
    };

    expect(acquire(half, spotify, T0, sync).result).toEqual({
      kind: "retry",
      retryAfterMs: 63,
    });
  });

  it("does not mint tokens when the clock goes backwards", () => {
    const state: BucketState = {
      ...initialBucketState(spotify, T0),
      tokens: 0,
      updatedAtMs: T0,
    };

    const outcome = acquire(state, spotify, T0 - 10_000, sync);

    expect(outcome.result.kind).toBe("retry");
    expect(outcome.state.tokens).toBe(0);
  });
});

describe("burst", () => {
  it("grants a whole burst at once, then refuses", () => {
    let state = initialBucketState(spotify, T0);

    for (let call = 0; call < spotify.burst; call += 1) {
      const outcome = acquire(state, spotify, T0, sync);

      expect(outcome.result.kind).toBe("granted");
      state = outcome.state;
    }

    expect(acquire(state, spotify, T0, sync).result).toEqual({
      kind: "retry",
      retryAfterMs: 125,
    });
  });

  it("caps an idle bucket at the burst instead of banking tokens", () => {
    const empty: BucketState = { ...initialBucketState(spotify, T0), tokens: 0 };
    const outcome = acquire(empty, spotify, T0 + 60_000, sync);

    expect(outcome.result.kind).toBe("granted");
    expect(outcome.state.tokens).toBe(spotify.burst - 1);
  });
});

describe("priority reservation", () => {
  it("refuses a non-interactive call that would eat the reserve", () => {
    const state = youtubeWithSpent(9_500);
    const outcome = acquire(state, youtube, T0, { cost: 100, priority: "bulk" });

    expect(outcome.result).toEqual({
      kind: "quota",
      quotaResetsAtMs: DEC_9_MIDNIGHT,
    });
  });

  it("lets an interactive call spend the reserve", () => {
    const state = youtubeWithSpent(9_500);
    const outcome = acquire(state, youtube, T0, interactive(100));

    expect(outcome.result.kind).toBe("granted");
    expect(outcome.state.quota?.spentUnits).toBe(9_600);
  });

  it("refuses an interactive call once the whole budget is spent", () => {
    const outcome = acquire(youtubeWithSpent(9_900), youtube, T0, interactive(200));

    expect(outcome.result).toEqual({
      kind: "quota",
      quotaResetsAtMs: DEC_9_MIDNIGHT,
    });
  });

  it("stops non-interactive spending at the reserve boundary", () => {
    expect(acquire(youtubeWithSpent(9_000), youtube, T0, sync).result.kind).toBe(
      "quota",
    );
    expect(
      acquire(youtubeWithSpent(8_999), youtube, T0, sync).result.kind,
    ).toBe("granted");
  });

  it("fails closed on a malformed cost instead of leaving the budget open", () => {
    for (const cost of [Number.NaN, -100, Number.POSITIVE_INFINITY]) {
      const outcome = acquire(initialBucketState(youtube, T0), youtube, T0, {
        cost,
        priority: "sync",
      });

      expect(outcome.result.kind).toBe("quota");
      expect(outcome.state.quota?.spentUnits).toBe(0);
    }
  });

  it("charges list calls one unit and search calls a hundred", () => {
    const state = initialBucketState(youtube, T0);
    const searched = acquire(state, youtube, T0, { cost: 100, priority: "sync" });
    const listed = acquire(searched.state, youtube, T0, sync);

    expect(searched.state.quota?.spentUnits).toBe(100);
    expect(listed.state.quota?.spentUnits).toBe(101);
  });
});

describe("daily quota reset", () => {
  it("resets the budget lazily at Pacific midnight", () => {
    const spent = youtubeWithSpent(10_000);
    const before = acquire(spent, youtube, DEC_9_MIDNIGHT - 1, sync);

    expect(before.result).toEqual({
      kind: "quota",
      quotaResetsAtMs: DEC_9_MIDNIGHT,
    });

    const after = acquire(spent, youtube, DEC_9_MIDNIGHT, sync);

    expect(after.result.kind).toBe("granted");
    expect(after.state.quota?.spentUnits).toBe(1);
    expect(after.state.quota?.dayEndsAtMs).toBe(
      Date.parse("2026-12-10T08:00:00Z"),
    );
  });

  it("resets on the first call after the spring DST change", () => {
    // The bucket was last touched at 20:00 PST on March 7, so its day ends at
    // midnight PST (08:00Z on March 8). The following midnight is PDT (07:00Z).
    const lastTouched = Date.parse("2026-03-08T04:00:00Z");
    const state = initialBucketState(youtube, lastTouched);
    const spent: BucketState =
      state.quota === null
        ? state
        : { ...state, quota: { ...state.quota, spentUnits: 10_000 } };

    expect(state.quota?.dayEndsAtMs).toBe(Date.parse("2026-03-08T08:00:00Z"));

    const outcome = acquire(spent, youtube, Date.parse("2026-03-08T08:30:00Z"), sync);

    expect(outcome.result.kind).toBe("granted");
    expect(outcome.state.quota?.dayEndsAtMs).toBe(
      Date.parse("2026-03-09T07:00:00Z"),
    );
  });

  it("resets on the first call after the autumn DST change", () => {
    const lastTouched = Date.parse("2026-11-01T06:30:00Z");
    const state = initialBucketState(youtube, lastTouched);
    const spent: BucketState =
      state.quota === null
        ? state
        : { ...state, quota: { ...state.quota, spentUnits: 10_000 } };

    expect(state.quota?.dayEndsAtMs).toBe(Date.parse("2026-11-01T07:00:00Z"));

    const outcome = acquire(spent, youtube, Date.parse("2026-11-01T20:00:00Z"), sync);

    expect(outcome.result.kind).toBe("granted");
    expect(outcome.state.quota?.dayEndsAtMs).toBe(
      Date.parse("2026-11-02T08:00:00Z"),
    );
  });

  it("starts a budget for a bucket stored before the service had one", () => {
    const stored: BucketState = {
      ...initialBucketState(youtube, T0),
      quota: null,
    };
    const outcome = acquire(stored, youtube, T0, { cost: 5, priority: "sync" });

    expect(outcome.result.kind).toBe("granted");
    expect(outcome.state.quota).toEqual({
      spentUnits: 5,
      dayEndsAtMs: DEC_9_MIDNIGHT,
    });
  });

  it("does not track a quota for budget-less services", () => {
    const state = initialBucketState(spotify, T0);

    expect(state.quota).toBeNull();
    expect(acquire(state, spotify, T0, sync).state.quota).toBeNull();
  });
});

describe("429 pause", () => {
  it("refuses every caller until the pause expires", () => {
    const paused = report429(initialBucketState(spotify, T0), spotify, T0, 5_000);

    expect(acquire(paused, spotify, T0 + 1_000, sync).result).toEqual({
      kind: "retry",
      retryAfterMs: 4_000,
    });
    expect(acquire(paused, spotify, T0 + 5_000, sync).result.kind).toBe(
      "granted",
    );
  });

  it("pauses both priorities and does not spend a token", () => {
    const paused = report429(initialBucketState(spotify, T0), spotify, T0, 1_000);

    expect(acquire(paused, spotify, T0, interactive()).result.kind).toBe("retry");
    expect(paused.tokens).toBe(spotify.burst);
  });

  it("caps a long Retry-After instead of parking the service for a day", () => {
    const paused = report429(
      initialBucketState(spotify, T0),
      spotify,
      T0,
      24 * 60 * 60 * 1000,
    );

    expect(paused.pausedUntilMs).toBe(T0 + 15 * 60 * 1000);
  });

  it("never shortens an existing pause", () => {
    const first = report429(initialBucketState(spotify, T0), spotify, T0, 10_000);
    const second = report429(first, spotify, T0 + 1_000, 1_000);

    expect(second.pausedUntilMs).toBe(T0 + 10_000);
  });

  it("ignores a non-finite Retry-After", () => {
    const paused = report429(
      initialBucketState(spotify, T0),
      spotify,
      T0,
      Number.NaN,
    );

    expect(paused.pausedUntilMs).toBe(T0);
  });
});

describe("state threading", () => {
  it("keeps the refill instant in step with the last call", () => {
    const state = spend(initialBucketState(spotify, T0), T0 + 10);

    expect(state.updatedAtMs).toBe(T0 + 10);
    expect(state.tokens).toBe(spotify.burst - 1);
  });
});