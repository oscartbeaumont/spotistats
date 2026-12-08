import { Cause, Context, Duration, Effect, Layer, Option } from "effect";

import type { ServiceId } from "~/api";

import type { AcquireRequest, Priority } from "./bucket";
import {
  ServiceQuotaExhausted,
  ServiceRateLimited,
  UpstreamLimiterUnavailable,
} from "./errors";
import type { AcquireReply, ReportReply } from "./protocol";

/**
 * The one way an upstream music call is made.
 *
 * Every caller acquires an allowance before the request and reports a 429
 * back, so all tabs, workflows and the cron share one view of what a service
 * will accept. Retries live here too: the alternative is every service
 * growing its own backoff, and every one of them differing.
 */

export interface UpstreamRequest {
  /** Units against a daily budget; see `youtubeCost` in `config.ts`. */
  readonly cost: number;
  readonly priority: Priority;
}

/** The methods this client needs from one limiter instance. */
export interface LimiterStub {
  acquire(request: AcquireRequest): Promise<AcquireReply>;
  report429(retryAfterMs: number): Promise<ReportReply>;
}

/** The binding surface, narrowed so tests can stand in for the platform. */
export interface LimiterNamespace {
  idFromName(name: string): DurableObjectId;
  get(id: DurableObjectId): LimiterStub;
}

export interface LimiterSource {
  readonly UPSTREAM_LIMITER: LimiterNamespace;
}

export interface UpstreamService {
  /**
   * Acquires an allowance, runs `operation`, and retries it when the upstream
   * reports a rate limit. The operation's own failures pass through untouched.
   */
  readonly call: <A, E>(
    service: ServiceId,
    request: UpstreamRequest,
    operation: Effect.Effect<A, E>,
  ) => Effect.Effect<
    A,
    E | ServiceRateLimited | ServiceQuotaExhausted | UpstreamLimiterUnavailable
  >;
}

export interface UpstreamOptions {
  /** Attempts of the operation, including the first. */
  readonly maxAttempts?: number;
  /**
   * The longest wait this client will sleep through. A workflow that needs
   * longer uses `step.sleep`; an interactive request cannot wait it out and
   * receives `ServiceRateLimited` instead.
   */
  readonly maxWaitMs?: number;
  /** First retry delay; each retry doubles it, up to `maxWaitMs`. */
  readonly baseDelayMs?: number;
  /** Injected in tests so jitter is deterministic. */
  readonly random?: () => number;
  /** Injected in tests so retries do not spend wall time. */
  readonly sleep?: (ms: number) => Effect.Effect<void>;
}

const DEFAULTS = {
  maxAttempts: 5,
  maxWaitMs: 30_000,
  baseDelayMs: 500,
} as const;

/** Resolves the one instance that belongs to a service. */
const stubOf = (source: LimiterSource, service: ServiceId): LimiterStub => {
  const namespace = source.UPSTREAM_LIMITER;

  return namespace.get(namespace.idFromName(service));
};

const unavailable = (service: ServiceId, cause: unknown) =>
  new UpstreamLimiterUnavailable({
    service,
    message: `The upstream limiter for ${service} failed: ${String(cause)}`,
  });

/** A limiter instance that was not addressed by a service id. */
const misaddressed = (service: ServiceId, name: string) =>
  new UpstreamLimiterUnavailable({
    service,
    message: `The upstream limiter for ${service} was addressed as "${name === "" ? "an unnamed id" : name}", not a service id.`,
  });

const make = (
  source: LimiterSource,
  options: UpstreamOptions = {},
): UpstreamService => {
  const maxAttempts = options.maxAttempts ?? DEFAULTS.maxAttempts;
  const maxWaitMs = options.maxWaitMs ?? DEFAULTS.maxWaitMs;
  const baseDelayMs = options.baseDelayMs ?? DEFAULTS.baseDelayMs;
  const random = options.random ?? Math.random;
  const sleep =
    options.sleep ?? ((ms: number) => Effect.sleep(Duration.millis(ms)));

  const acquireAllowance = (
    service: ServiceId,
    request: UpstreamRequest,
  ): Effect.Effect<AcquireReply, UpstreamLimiterUnavailable> =>
    Effect.tryPromise({
      try: () => stubOf(source, service).acquire(request),
      catch: (cause) => unavailable(service, cause),
    });

  const reportRateLimit = (
    service: ServiceId,
    retryAfterMs: number,
  ): Effect.Effect<void, UpstreamLimiterUnavailable> =>
    Effect.gen(function* () {
      const reply = yield* Effect.tryPromise({
        try: () => stubOf(source, service).report429(retryAfterMs),
        catch: (cause) => unavailable(service, cause),
      });

      if (reply.kind === "unknown-service") {
        return yield* misaddressed(service, reply.name);
      }
    });

  /**
   * Waits for a grant, re-acquiring after each refusal. A wait longer than
   * this client will sleep through is reported to the caller instead of
   * parking a request for minutes.
   */
  const waitForGrant = (
    service: ServiceId,
    request: UpstreamRequest,
    waitsLeft: number,
  ): Effect.Effect<
    void,
    ServiceRateLimited | ServiceQuotaExhausted | UpstreamLimiterUnavailable
  > =>
    Effect.gen(function* () {
      const result = yield* acquireAllowance(service, request);

      switch (result.kind) {
        case "granted":
          return;
        case "unknown-service":
          return yield* misaddressed(service, result.name);
        case "quota":
          return yield* new ServiceQuotaExhausted({
            resetsAtMs: result.quotaResetsAtMs,
          });
        case "retry":
          if (waitsLeft <= 0 || result.retryAfterMs > maxWaitMs) {
            return yield* new ServiceRateLimited({
              retryAfterMs: result.retryAfterMs,
            });
          }

          yield* sleep(result.retryAfterMs);

          return yield* waitForGrant(service, request, waitsLeft - 1);
      }
    });

  /**
   * Exponential backoff with jitter, between half and all of the ceiling, so
   * concurrent syncs that hit the same limit do not retry in lockstep.
   */
  const backoffMs = (attempt: number): number => {
    const ceiling = Math.min(baseDelayMs * 2 ** (attempt - 1), maxWaitMs);

    return Math.round(ceiling * (0.5 + random() * 0.5));
  };

  const attempt = <A, E>(
    service: ServiceId,
    request: UpstreamRequest,
    operation: Effect.Effect<A, E>,
    attemptsLeft: number,
  ): Effect.Effect<
    A,
    E | ServiceRateLimited | ServiceQuotaExhausted | UpstreamLimiterUnavailable
  > =>
    Effect.gen(function* () {
      // The first acquire is not a wait; `maxAttempts` bounds the whole call.
      yield* waitForGrant(service, request, maxAttempts - 1);

      // `catchCause` rather than a typed catch: the operation's error type is
      // the caller's, so the rate limit is recognised from the cause and every
      // other failure (typed, defect or interrupt) re-fails unchanged.
      return yield* Effect.catchCause(operation, (cause) => {
        const error = Option.getOrNull(Cause.findErrorOption(cause));

        if (!(error instanceof ServiceRateLimited)) {
          return Effect.failCause(cause);
        }

        const waitMs =
          error.retryAfterMs > 0
            ? error.retryAfterMs
            : backoffMs(maxAttempts - attemptsLeft + 1);

        return Effect.gen(function* () {
          // Every caller backs off together, including the ones that did not
          // see this 429 themselves.
          yield* reportRateLimit(service, waitMs);

          if (attemptsLeft <= 1 || waitMs > maxWaitMs) {
            return yield* new ServiceRateLimited({ retryAfterMs: waitMs });
          }

          yield* sleep(waitMs);

          return yield* attempt(service, request, operation, attemptsLeft - 1);
        });
      });
    });

  const call: UpstreamService["call"] = (service, request, operation) =>
    attempt(service, request, operation, maxAttempts);

  return { call };
};

export class Upstream extends Context.Service<Upstream, UpstreamService>()(
  "spotistats/Upstream",
) {
  static readonly make = make;

  static readonly layer = (
    source: LimiterSource,
    options?: UpstreamOptions,
  ): Layer.Layer<Upstream> => Layer.succeed(this, this.make(source, options));
}