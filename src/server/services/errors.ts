import { Schema } from "effect";

import {
  ServiceQuotaExhausted,
  ServiceRateLimited,
  UpstreamLimiterUnavailable,
} from "../limiter/errors";

/**
 * The typed failures of a music service (ARCHITECTURE §6.2).
 *
 * They live here, separate from any one implementation, so the HTTP handlers,
 * the sync engine and the workflows all catch the same class. The service id
 * is a string rather than `ServiceId` because a stored identity's service is
 * not narrowed yet when a failure is built; the error should describe what
 * happened even if the row is malformed.
 */

/** The upstream rejected the access token: the connection needs signing in again. */
export class ServiceUnauthorized extends Schema.TaggedError<
  ServiceUnauthorized,
  { readonly brand: unique symbol }
>()("ServiceUnauthorized", {
  service: Schema.String,
  message: Schema.String,
}) {}

/**
 * The token is valid but lacks scopes the call needs. The UI runs the
 * incremental consent flow for exactly these scopes before retrying (T11).
 */
export class ServiceScopeMissing extends Schema.TaggedError<
  ServiceScopeMissing,
  { readonly brand: unique symbol }
>()("ServiceScopeMissing", {
  service: Schema.String,
  scopes: Schema.Array(Schema.String),
}) {}

/**
 * The service cannot do this at all, whatever scopes it has: YouTube has no
 * saved albums, Last.fm has no playlists. The UI disables that choice rather
 * than letting a transfer fail at write time.
 */
export class ServiceNotSupported extends Schema.TaggedError<
  ServiceNotSupported,
  { readonly brand: unique symbol }
>()("ServiceNotSupported", {
  service: Schema.String,
  /** The missing capability, named the way the caller asked for it. */
  capability: Schema.String,
}) {}

/** The upstream failed in a way that is not a rate limit or an auth problem. */
export class ServiceUpstreamError extends Schema.TaggedError<
  ServiceUpstreamError,
  { readonly brand: unique symbol }
>()("ServiceUpstreamError", {
  service: Schema.String,
  /** The HTTP status, or `null` when the request never reached the service. */
  status: Schema.NullOr(Schema.Finite),
  message: Schema.String,
}) {}

/** The service's flag is off, so nothing may call or offer it (ARCHITECTURE §9). */
export class ServiceDisabled extends Schema.TaggedError<
  ServiceDisabled,
  { readonly brand: unique symbol }
>()("ServiceDisabled", {
  service: Schema.String,
}) {}

/**
 * Re-exported so a caller has one import for every service failure. The
 * limiter's classes keep their identity: a `ServiceRateLimited` raised by
 * `serviceFetch` is the same value the limiter retries on.
 */
export {
  ServiceQuotaExhausted,
  ServiceRateLimited,
  UpstreamLimiterUnavailable,
};

/** Every failure a music service (or the limiter in front of it) declares. */
export type ServiceError =
  | ServiceUnauthorized
  | ServiceScopeMissing
  | ServiceNotSupported
  | ServiceUpstreamError
  | ServiceDisabled
  | ServiceRateLimited
  | ServiceQuotaExhausted
  | UpstreamLimiterUnavailable;
