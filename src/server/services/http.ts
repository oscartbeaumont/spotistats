import { Effect, Schema } from "effect";

import type { ServiceId } from "~/api";

import type { Priority } from "../limiter/bucket";
import { Upstream } from "../limiter/client";
import {
  ServiceRateLimited,
  ServiceScopeMissing,
  ServiceUnauthorized,
  ServiceUpstreamError,
  type ServiceError,
} from "./errors";

/**
 * The one way a service talks to its upstream (ARCHITECTURE §6.4).
 *
 * Every call acquires the service's limiter allowance, maps the upstream's
 * answer to a declared failure and decodes the body through the caller's
 * schema. Retries and shared backoff live in the limiter client, so a service
 * implementation only describes *what* it fetches and *what* the JSON is.
 */

export interface ServiceCallOptions {
  /** Units against a daily budget; see the limiter's table. */
  readonly cost: number;
  readonly priority: Priority;
  /**
   * The scopes this call needed. Named when the upstream answers 403 with a
   * scope error, so the client can request exactly what is missing.
   */
  readonly scopes?: readonly string[];
  /**
   * The request is an OAuth token call. A 401 there is about the client's own
   * credentials, not the access token, so its body is read and classified by
   * the service instead of becoming a rejected-token failure that would ask
   * every connected user to sign in again.
   */
  readonly tokenEndpoint?: boolean;
}

export interface ServiceFetchOptions<
  S extends Schema.ConstraintDecoder<unknown>,
> extends ServiceCallOptions {
  readonly schema: S;
}

/** A body read only for an error message, never for a successful decode. */
const readText = (response: Response): Effect.Effect<string> =>
  Effect.promise(() => response.text().catch(() => ""));

/** Keeps a pathological upstream error page out of logs and error payloads. */
const detailLimit = 500;

const detail = (body: string): string => {
  const trimmed = body.trim();

  return trimmed.length <= detailLimit ? trimmed : `${trimmed.slice(0, detailLimit)}…`;
};

/**
 * The exact wording providers use when a call needs a scope the token lacks.
 *
 * A bare "scope" is not enough: a refusal can mention a playlist's scope or a
 * request being out of scope, and turning that into incremental consent would
 * send the user through a flow that cannot fix it. These are Spotify's
 * "Insufficient client scope", Google's "insufficient authentication scopes"
 * and `insufficientPermissions`, and an OAuth
 * `WWW-Authenticate: Bearer error="insufficient_scope"` header.
 */
const scopeDenialSignals = [
  "insufficient_scope",
  "insufficient client scope",
  "insufficient authentication scopes",
  "insufficientpermissions",
] as const;

const isScopeDenial = (response: Response, body: string): boolean => {
  const text = `${response.headers.get("www-authenticate") ?? ""} ${body}`.toLowerCase();

  return scopeDenialSignals.some((signal) => text.includes(signal));
};

/**
 * A paginated response's `next` link, resolved against the service's API
 * origin.
 *
 * Every request carries the user's access token, so a link to another host is
 * never followed: a compromised or misconfigured upstream cannot redirect a
 * token elsewhere. A missing or off-origin link returns `null`, which ends the
 * pagination.
 */
export const nextPathFor = (
  next: string | null | undefined,
  origin: string,
): string | null => {
  if (next === undefined || next === null || next === "") return null;

  try {
    const url = new URL(next, origin);

    return url.origin === origin ? url.toString() : null;
  } catch {
    return null;
  }
};

/**
 * `Retry-After` as milliseconds. The header is normally a number of seconds;
 * an HTTP date is legal too, so it is parsed rather than assumed numeric.
 */
const retryAfterMs = (header: string | null): number => {
  if (header === null) return 0;

  const seconds = Number(header);

  if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1000;

  const date = Date.parse(header);

  return Number.isFinite(date) ? Math.max(0, date - Date.now()) : 0;
};

const upstreamFailure = (
  service: ServiceId,
  status: number | null,
  message: string,
): ServiceUpstreamError => new ServiceUpstreamError({ service, status, message });

/**
 * Fetches and maps the response, before the limiter's retry policy is wrapped
 * around it. A 429 becomes `ServiceRateLimited`, which the limiter recognises
 * and reports to every caller.
 */
const perform = (
  service: ServiceId,
  request: Request,
  tokenEndpoint: boolean,
): Effect.Effect<
  Response,
  | ServiceUnauthorized
  | ServiceScopeMissing
  | ServiceRateLimited
  | ServiceUpstreamError
> =>
  Effect.gen(function* () {
    const response = yield* Effect.tryPromise({
      // The limiter re-runs this effect on every 429 retry, and a Request's
      // body can only be read once. A clone gives each attempt a fresh body;
      // without it every write retry failed with "body already used".
      // Workers' generated types give `clone()` a CF-specific generic that
      // `fetch` does not name, so the cast restores the standard input type.
      try: () => fetch(request.clone() as Parameters<typeof fetch>[0]),
      catch: (cause) =>
        upstreamFailure(
          service,
          null,
          `${service} request failed: ${String(cause)}`,
        ),
    });

    // A token-endpoint 401 is about the application's credentials, not the
    // user's access token. Read its body so the caller can tell
    // `invalid_client` (server misconfiguration) from `invalid_grant` (a dead
    // authorization) instead of marking every user for re-auth.
    if (response.status === 401 && tokenEndpoint) {
      const body = yield* readText(response);

      return yield* upstreamFailure(
        service,
        401,
        `${service} rejected the token request: ${detail(body)}`,
      );
    }

    if (response.status === 401) {
      return yield* new ServiceUnauthorized({
        service,
        message: `${service} rejected the access token`,
      });
    }

    if (response.status === 403) {
      const body = yield* readText(response);

      if (isScopeDenial(response, body)) {
        return yield* new ServiceScopeMissing({
          service,
          scopes: [],
        });
      }

      return yield* upstreamFailure(
        service,
        403,
        `${service} refused the request: ${detail(body)}`,
      );
    }

    if (response.status === 429) {
      return yield* new ServiceRateLimited({
        retryAfterMs: retryAfterMs(response.headers.get("Retry-After")),
      });
    }

    if (!response.ok) {
      const body = yield* readText(response);

      return yield* upstreamFailure(
        service,
        response.status,
        `${service} failed (${response.status}): ${detail(body)}`,
      );
    }

    return response;
  });

/**
 * Runs one upstream request through the limiter, keeping the response.
 *
 * Writes use this directly when they have no useful body; `serviceFetch` is
 * the same call plus a decode.
 */
export const serviceRequest = (
  service: ServiceId,
  request: Request,
  options: ServiceCallOptions,
): Effect.Effect<Response, ServiceError, Upstream> =>
  Effect.gen(function* () {
    const upstream = yield* Upstream;

    return yield* upstream.call(
      service,
      { cost: options.cost, priority: options.priority },
      perform(service, request, options.tokenEndpoint === true),
    );
  }).pipe(
    // The limiter does not know about scopes; add the ones the caller named
    // when the failure is a scope denial.
    Effect.catchTag("ServiceScopeMissing", (error) =>
      Effect.fail(
        new ServiceScopeMissing({
          service: error.service,
          scopes: [...(options.scopes ?? [])],
        }),
      ),
    ),
  );

const decode = <S extends Schema.ConstraintDecoder<unknown>>(
  service: ServiceId,
  schema: S,
  body: Schema.Json,
): Effect.Effect<S["Type"], ServiceUpstreamError> =>
  // The body is network JSON, so the static type carries nothing about the
  // generic schema's Encoded type; the unknown decoder is the honest one here.
  // oxlint-disable-next-line effecttsgo/prefer-typed-schema-decoder -- input is dynamic JSON, not the schema's Encoded type
  Schema.decodeUnknownEffect(schema)(body).pipe(
    Effect.mapError(
      (error) =>
        new ServiceUpstreamError({
          service,
          status: null,
          message: `Unexpected ${service} response: ${error.message}`,
        }),
    ),
  );

const readJson = (
  response: Response,
  service: ServiceId,
): Effect.Effect<Schema.Json, ServiceUpstreamError> =>
  Effect.tryPromise({
    // SAFETY: `Response.json()` resolves with `JSON.parse`'s output, which is
    // JSON by construction; a malformed body rejects instead of resolving.
    try: () => response.json<Schema.Json>(),
    catch: (cause) =>
      upstreamFailure(
        service,
        response.status,
        `${service} returned an unreadable body: ${String(cause)}`,
      ),
  });

/**
 * A JSON call: `serviceRequest` plus a schema decode.
 *
 * A 204 decodes as `null`, which is why a caller expecting an empty success
 * passes `Schema.NullOr(...)`.
 */
export const serviceFetch = <S extends Schema.ConstraintDecoder<unknown>>(
  service: ServiceId,
  request: Request,
  options: ServiceFetchOptions<S>,
): Effect.Effect<S["Type"], ServiceError, Upstream> =>
  Effect.gen(function* () {
    const response = yield* serviceRequest(service, request, options);
    const body =
      response.status === 204 ? null : yield* readJson(response, service);

    return yield* decode(service, options.schema, body);
  });
