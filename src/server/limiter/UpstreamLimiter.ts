import { DurableObject } from "cloudflare:workers";

import type { Env } from "../env";
import {
  acquire,
  type AcquireRequest,
  type BucketState,
  initialBucketState,
  report429,
} from "./bucket";
import { isServiceId, SERVICE_LIMITS, type ServiceLimit } from "./config";
import type { AcquireReply, ReportReply } from "./protocol";

/** The one row this object stores; the bucket is small enough to rewrite. */
const STATE_KEY = "bucket";

/**
 * The token bucket and daily quota for one upstream music service.
 *
 * One instance per service, addressed as
 * `env.UPSTREAM_LIMITER.get(env.UPSTREAM_LIMITER.idFromName(serviceId))`, so
 * the service id is the object's name and no request has to carry it. Work is
 * serialised by the platform, which makes the read-refill-write safe without a
 * lock.
 */
export class UpstreamLimiter extends DurableObject<Env> {
  /** Grants one request, or reports how long until the bucket would. */
  async acquire(request: AcquireRequest): Promise<AcquireReply> {
    const limit = this.limit();

    if (limit === null) {
      return { kind: "unknown-service", name: this.serviceName() };
    }

    const now = Date.now();
    const stored = await this.ctx.storage.get<BucketState>(STATE_KEY);
    const state = stored ?? initialBucketState(limit, now);
    const outcome = acquire(state, limit, now, request);

    await this.ctx.storage.put(STATE_KEY, outcome.state);

    return outcome.result;
  }

  /** Pauses every caller for this service after an upstream 429. */
  async report429(retryAfterMs: number): Promise<ReportReply> {
    const limit = this.limit();

    if (limit === null) {
      return { kind: "unknown-service", name: this.serviceName() };
    }

    const now = Date.now();
    const stored = await this.ctx.storage.get<BucketState>(STATE_KEY);
    const state = stored ?? initialBucketState(limit, now);

    await this.ctx.storage.put(
      STATE_KEY,
      report429(state, limit, now, retryAfterMs),
    );

    return { kind: "reported" };
  }

  /** The name the instance was addressed by; empty when it had none. */
  private serviceName(): string {
    return this.ctx.id.name ?? "";
  }

  /**
   * The limits for the service this instance belongs to, or `null` when the
   * caller addressed it by something else. A missing limit is reported back as
   * data, so a misaddressed instance fails as a typed error at the client
   * rather than as an opaque RPC rejection.
   */
  private limit(): ServiceLimit | null {
    const name = this.serviceName();

    return name !== "" && isServiceId(name) ? SERVICE_LIMITS[name] : null;
  }
}