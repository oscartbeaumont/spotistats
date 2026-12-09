import { Effect } from "effect";
import { describe, expect, it, vi } from "vitest";

import type { AcquireRequest, AcquireResult } from "./bucket";
import {
  type LimiterNamespace,
  type LimiterStub,
  Upstream,
  type UpstreamOptions,
} from "./client";
import type { ReportReply } from "./protocol";
import {
  ServiceQuotaExhausted,
  ServiceRateLimited,
  UpstreamLimiterUnavailable,
} from "./errors";

/**
 * The client is tested against a limiter double, so the retry policy, the
 * waits and the error mapping are pinned without a Durable Object or a clock.
 */

/** A structural stand-in for the platform's opaque id. */
const idOf = (name: string): DurableObjectId => ({
  name,
  toString: () => name,
  equals: (other) => other.name === name,
});

const namespaceOf = (stub: LimiterStub): LimiterNamespace => ({
  idFromName: idOf,
  get: () => stub,
});

const limiter = (overrides: Partial<LimiterStub> = {}): LimiterStub => ({
  acquire: async () => ({ kind: "granted", grantedAtMs: 0 }),
  report429: async () => ({ kind: "reported" }),
  ...overrides,
});

const run = <A, E>(
  stub: LimiterStub,
  options: UpstreamOptions,
  program: Effect.Effect<A, E, Upstream>,
): Promise<A> =>
  Effect.runPromise(
    program.pipe(
      Effect.provide(
        Upstream.layer({ UPSTREAM_LIMITER: namespaceOf(stub) }, options),
      ),
    ),
  );

/** No real waiting, and jitter pinned to the bottom of its range. */
const fast: UpstreamOptions = {
  sleep: () => Effect.void,
  random: () => 0,
};

const request: AcquireRequest = { cost: 1, priority: "interactive" };

const call = <A, E>(
  stub: LimiterStub,
  operation: Effect.Effect<A, E>,
  options: UpstreamOptions = fast,
) =>
  run(
    stub,
    options,
    Effect.gen(function* () {
      const upstream = yield* Upstream;

      return yield* upstream.call("youtube-music", request, operation);
    }),
  );

describe("granted calls", () => {
  it("acquires once, runs the operation and returns its value", async () => {
    const acquire = vi.fn(async () => ({ kind: "granted", grantedAtMs: 0 }) as const);
    const stub = limiter({ acquire });

    await expect(call(stub, Effect.succeed("played"))).resolves.toBe("played");
    expect(acquire).toHaveBeenCalledOnce();
    expect(acquire).toHaveBeenCalledWith(request);
  });

  it("passes the cost and priority through to the limiter", async () => {
    const acquire = vi.fn(async () => ({ kind: "granted", grantedAtMs: 0 }) as const);
    const namespace = namespaceOf(limiter({ acquire }));
    const idFromName = vi.spyOn(namespace, "idFromName");

    await Effect.runPromise(
      Effect.gen(function* () {
        const upstream = yield* Upstream;

        return yield* upstream.call(
          "youtube-music",
          { cost: 100, priority: "bulk" },
          Effect.succeed("searched"),
        );
      }).pipe(Effect.provide(Upstream.layer({ UPSTREAM_LIMITER: namespace }, fast))),
    );

    expect(idFromName).toHaveBeenCalledWith("youtube-music");
    expect(acquire).toHaveBeenCalledWith({ cost: 100, priority: "bulk" });
  });
});

describe("waiting for the bucket", () => {
  it("sleeps for the reported delay and re-acquires", async () => {
    const sleeps: number[] = [];
    const replies: AcquireResult[] = [
      { kind: "retry", retryAfterMs: 120 },
      { kind: "granted", grantedAtMs: 120 },
    ];
    const acquire = vi.fn(async () => replies.shift() ?? { kind: "granted" as const, grantedAtMs: 0 });

    await call(limiter({ acquire }), Effect.succeed("ok"), {
      ...fast,
      sleep: (ms) => {
        sleeps.push(ms);
        return Effect.void;
      },
    });

    expect(acquire).toHaveBeenCalledTimes(2);
    expect(sleeps).toEqual([120]);
  });

  it("fails with ServiceRateLimited when the wait is longer than a request", async () => {
    const acquire = vi.fn(
      async (): Promise<AcquireResult> => ({ kind: "retry", retryAfterMs: 60_000 }),
    );
    const sleeps: number[] = [];

    await expect(
      call(limiter({ acquire }), Effect.succeed("ok"), {
        ...fast,
        maxWaitMs: 30_000,
        sleep: (ms) => {
          sleeps.push(ms);
          return Effect.void;
        },
      }),
    ).rejects.toMatchObject({ _tag: "ServiceRateLimited", retryAfterMs: 60_000 });
    expect(sleeps).toEqual([]);
  });

  it("stops re-acquiring after maxAttempts waits", async () => {
    const acquire = vi.fn(
      async (): Promise<AcquireResult> => ({ kind: "retry", retryAfterMs: 10 }),
    );
    const sleeps: number[] = [];

    await expect(
      call(limiter({ acquire }), Effect.succeed("ok"), {
        ...fast,
        maxAttempts: 3,
        sleep: (ms) => {
          sleeps.push(ms);
          return Effect.void;
        },
      }),
    ).rejects.toMatchObject({ _tag: "ServiceRateLimited" });
    expect(acquire).toHaveBeenCalledTimes(3);
    expect(sleeps).toEqual([10, 10]);
  });
});

describe("rate limits", () => {
  it("reports the 429 to every caller and retries after the given delay", async () => {
    const report429 = vi.fn(
      async (): Promise<ReportReply> => ({ kind: "reported" }),
    );
    const sleeps: number[] = [];
    let attempts = 0;

    const operation = Effect.suspend(() => {
      attempts += 1;

      return attempts === 1
        ? Effect.fail(new ServiceRateLimited({ retryAfterMs: 2_000 }))
        : Effect.succeed("eventually");
    });

    await expect(
      call(limiter({ report429 }), operation, {
        ...fast,
        sleep: (ms) => {
          sleeps.push(ms);
          return Effect.void;
        },
      }),
    ).resolves.toBe("eventually");

    expect(report429).toHaveBeenCalledWith(2_000);
    expect(sleeps).toEqual([2_000]);
    expect(attempts).toBe(2);
  });

  it("backs off with jitter when the upstream gives no delay", async () => {
    const report429 = vi.fn(
      async (): Promise<ReportReply> => ({ kind: "reported" }),
    );
    const sleeps: number[] = [];
    let attempts = 0;

    const operation = Effect.suspend(() => {
      attempts += 1;

      return attempts === 1
        ? Effect.fail(new ServiceRateLimited({ retryAfterMs: 0 }))
        : Effect.succeed("ok");
    });

    await call(limiter({ report429 }), operation, {
      ...fast,
      baseDelayMs: 500,
      sleep: (ms) => {
        sleeps.push(ms);
        return Effect.void;
      },
    });

    // Half of a 500ms ceiling, because the injected jitter is 0.
    expect(report429).toHaveBeenCalledWith(250);
    expect(sleeps).toEqual([250]);
  });

  it("gives up after maxAttempts and keeps the last delay", async () => {
    const report429 = vi.fn(
      async (): Promise<ReportReply> => ({ kind: "reported" }),
    );
    const sleeps: number[] = [];
    const operation = Effect.fail(new ServiceRateLimited({ retryAfterMs: 10 }));

    await expect(
      call(limiter({ report429 }), operation, {
        ...fast,
        maxAttempts: 3,
        sleep: (ms) => {
          sleeps.push(ms);
          return Effect.void;
        },
      }),
    ).rejects.toMatchObject({ _tag: "ServiceRateLimited", retryAfterMs: 10 });

    expect(report429).toHaveBeenCalledTimes(3);
    expect(sleeps).toEqual([10, 10]);
  });

  it("shares one attempt budget between bucket waits and 429 retries", async () => {
    // Two waits for an empty bucket leave one attempt for the operation. A
    // 429 after that must fail rather than grant another round of waits: the
    // old code budgeted each kind of retry separately.
    let acquires = 0;
    const acquire = vi.fn(async (): Promise<AcquireResult> => {
      acquires += 1;

      return acquires <= 2
        ? { kind: "retry", retryAfterMs: 10 }
        : { kind: "granted", grantedAtMs: 20 };
    });
    const report429 = vi.fn(
      async (): Promise<ReportReply> => ({ kind: "reported" }),
    );
    const sleeps: number[] = [];
    const operation = vi.fn(() =>
      Effect.fail(new ServiceRateLimited({ retryAfterMs: 20 })),
    );

    await expect(
      call(limiter({ acquire, report429 }), Effect.suspend(operation), {
        ...fast,
        maxAttempts: 3,
        sleep: (ms) => {
          sleeps.push(ms);
          return Effect.void;
        },
      }),
    ).rejects.toMatchObject({ _tag: "ServiceRateLimited", retryAfterMs: 20 });

    expect(acquire).toHaveBeenCalledTimes(3);
    expect(operation).toHaveBeenCalledTimes(1);
    expect(sleeps).toEqual([10, 10]);
    expect(report429).toHaveBeenCalledTimes(1);
  });

  it("does not sleep past maxWaitMs even when the upstream asks", async () => {
    const report429 = vi.fn(
      async (): Promise<ReportReply> => ({ kind: "reported" }),
    );
    const sleeps: number[] = [];

    await expect(
      call(
        limiter({ report429 }),
        Effect.fail(new ServiceRateLimited({ retryAfterMs: 60_000 })),
        {
          ...fast,
          sleep: (ms) => {
            sleeps.push(ms);
            return Effect.void;
          },
        },
      ),
    ).rejects.toMatchObject({ retryAfterMs: 60_000 });

    expect(report429).toHaveBeenCalledWith(60_000);
    expect(sleeps).toEqual([]);
  });

  it("leaves every other failure untouched", async () => {
    const report429 = vi.fn(
      async (): Promise<ReportReply> => ({ kind: "reported" }),
    );
    class Rejected extends Error {
      readonly _tag = "Rejected";
    }

    await expect(
      call(limiter({ report429 }), Effect.fail(new Rejected("no"))),
    ).rejects.toMatchObject({ _tag: "Rejected" });
    expect(report429).not.toHaveBeenCalled();
  });
});

describe("failures", () => {
  it("reports an exhausted quota with its reset instant", async () => {
    const acquire = vi.fn(
      async (): Promise<AcquireResult> => ({
        kind: "quota",
        quotaResetsAtMs: 1_700_000_000_000,
      }),
    );
    const operation = vi.fn(() => Effect.succeed("never"));

    await expect(
      call(limiter({ acquire }), Effect.suspend(operation)),
    ).rejects.toBeInstanceOf(ServiceQuotaExhausted);
    expect(operation).not.toHaveBeenCalled();
  });

  it("fails closed when the limiter cannot be reached", async () => {
    const acquire = vi.fn(async () => {
      throw new Error("Durable Object unavailable");
    });

    await expect(call(limiter({ acquire }), Effect.succeed("never"))).rejects.toBeInstanceOf(
      UpstreamLimiterUnavailable,
    );
  });

  it("fails the call when the limiter instance is misaddressed", async () => {
    const acquire = vi.fn(
      async (): Promise<AcquireResult | { kind: "unknown-service"; name: string }> => ({
        kind: "unknown-service",
        name: "not-a-service",
      }),
    );
    const operation = vi.fn(() => Effect.succeed("never"));

    await expect(
      call(limiter({ acquire }), Effect.suspend(operation)),
    ).rejects.toMatchObject({
      _tag: "UpstreamLimiterUnavailable",
      service: "youtube-music",
      message: expect.stringContaining('"not-a-service"'),
    });
    expect(operation).not.toHaveBeenCalled();
  });

  it("fails the call when the 429 report is sent to a misaddressed instance", async () => {
    const report429 = vi.fn(
      async (): Promise<ReportReply> => ({
        kind: "unknown-service",
        name: "",
      }),
    );

    await expect(
      call(
        limiter({ report429 }),
        Effect.fail(new ServiceRateLimited({ retryAfterMs: 10 })),
      ),
    ).rejects.toMatchObject({
      _tag: "UpstreamLimiterUnavailable",
      message: expect.stringContaining("an unnamed id"),
    });
  });

  it("fails the call when the 429 report itself cannot be delivered", async () => {
    const report429 = vi.fn(
      async (): Promise<ReportReply> => {
        throw new Error("Durable Object unavailable");
      },
    );

    await expect(
      call(
        limiter({ report429 }),
        Effect.fail(new ServiceRateLimited({ retryAfterMs: 1 })),
      ),
    ).rejects.toBeInstanceOf(UpstreamLimiterUnavailable);
  });
});