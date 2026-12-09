import { Schema } from "effect";

/**
 * The failures the limiter itself produces (ARCHITECTURE §6.2).
 *
 * They live beside the limiter rather than in the HTTP contract because the
 * services, workflows and jobs all share them before any route exposes them;
 * the service tasks import these classes so one failure has one identity.
 */

/** The upstream asked us to slow down; wait this long before the next call. */
export class ServiceRateLimited extends Schema.TaggedError<
  ServiceRateLimited,
  { readonly brand: unique symbol }
>()("ServiceRateLimited", {
  retryAfterMs: Schema.Finite,
}) {}

/** The service's daily budget is spent; it resets at the given instant. */
export class ServiceQuotaExhausted extends Schema.TaggedError<
  ServiceQuotaExhausted,
  { readonly brand: unique symbol }
>()("ServiceQuotaExhausted", {
  resetsAtMs: Schema.Finite,
}) {}

/**
 * The limiter Durable Object could not be reached or refused the request.
 *
 * A limiter that cannot answer fails the call closed: without it there is no
 * allowance to spend, and guessing would turn a limiter outage into an
 * upstream outage.
 */
export class UpstreamLimiterUnavailable extends Schema.TaggedError<
  UpstreamLimiterUnavailable,
  { readonly brand: unique symbol }
>()("UpstreamLimiterUnavailable", {
  service: Schema.String,
  message: Schema.String,
}) {}