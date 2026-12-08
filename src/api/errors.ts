import { Schema } from "effect";

/**
 * An upstream dependency (a music service, D1 or a Durable Object) rejected or
 * failed a call. The client receives this as a typed 502 instead of a generic
 * 500.
 *
 * It lives beside the contract rather than inside `index.ts` so the job
 * contract can declare its errors without importing the module that imports it.
 */
export class UpstreamError extends Schema.TaggedError<
  UpstreamError,
  { readonly brand: unique symbol }
>()("UpstreamError", {
  service: Schema.String,
  message: Schema.String,
  /** The HTTP status the upstream returned, when there was one. */
  status: Schema.NullOr(Schema.Finite),
  /** The upstream's `Retry-After`, in milliseconds, when it asked us to wait. */
  retryAfterMs: Schema.optional(Schema.Finite),
}) {}
