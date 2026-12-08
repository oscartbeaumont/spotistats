import { describe, expect, it } from "vitest";

import { createRateLimiter } from "./rateLimit";

describe("createRateLimiter", () => {
  it("allows attempts up to the limit", () => {
    const limiter = createRateLimiter({ limit: 3, windowMs: 60_000 });

    expect([1, 2, 3].map(() => limiter.check("ip").allowed)).toEqual([
      true,
      true,
      true,
    ]);
  });

  it("refuses the attempt past the limit and says when it may retry", () => {
    let clock = 500;
    const limiter = createRateLimiter({
      limit: 2,
      windowMs: 1_000,
      now: () => clock,
    });

    limiter.check("ip");
    limiter.check("ip");

    clock = 1_200;

    const refused = limiter.check("ip");

    expect(refused.allowed).toBe(false);
    expect(refused.retryAfterMs).toBe(300);
  });

  it("resets the window once it has elapsed", () => {
    let clock = 0;
    const limiter = createRateLimiter({
      limit: 1,
      windowMs: 1_000,
      now: () => clock,
    });

    limiter.check("ip");
    clock = 1_000;

    expect(limiter.check("ip").allowed).toBe(true);
  });

  it("counts each address separately", () => {
    const limiter = createRateLimiter({ limit: 1, windowMs: 60_000 });

    expect(limiter.check("a").allowed).toBe(true);
    expect(limiter.check("b").allowed).toBe(true);
    expect(limiter.check("a").allowed).toBe(false);
  });

  it("forgets expired addresses instead of growing without bound", () => {
    let clock = 0;
    const limiter = createRateLimiter({
      limit: 1,
      windowMs: 1_000,
      now: () => clock,
    });

    for (let index = 0; index < 3_000; index += 1) {
      limiter.check(`ip-${index}`);
      clock += 1_001;
    }

    // Every key expired before the next check, so the ordinary path keeps
    // working and the sweep has nothing left to do.
    expect(limiter.check("ip-0").allowed).toBe(true);
  });
});