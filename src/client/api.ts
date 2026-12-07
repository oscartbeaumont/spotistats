import { Effect, Predicate, Schedule, Schema } from "effect";
import { layer as fetchHttpClientLayer } from "effect/http/FetchHttpClient";
import { HttpApiClient } from "effect/http-api";
import { untrack } from "solid-js";

import { Api } from "~/api";
import type { InsightsQuery, WeeklyHistoryQuery } from "~/api";

import { errorMessage } from "~/lib/errors";

import { SpotifyUnauthenticatedError } from "./spotify";
import { authStore, setAuthStore } from "./storage";

/**
 * The type-safe client for the Spotistats worker, generated from the shared
 * `Api` definition. Success and error types come straight from the server.
 */

const baseUrl =
  globalThis.location !== undefined
    ? globalThis.location.origin
    : "http://localhost";

const client = Effect.runSync(
  HttpApiClient.make(Api, { baseUrl }).pipe(Effect.provide(fetchHttpClientLayer)),
);

/**
 * A dropped or interrupted connection is a transport failure, not an answer.
 * Safari reports it as `TypeError: Load failed`, which the client wraps as an
 * `HttpClientError` with a `TransportError` reason. A single dropped fetch used
 * to reach the error boundary and blank the page, so retry it a few times
 * before treating it as final. Retrying is safe here: the account routes are
 * reads or idempotent writes, and the worker is one origin away.
 */
const transient = <E>(error: E): boolean => {
  if (
    Predicate.hasProperty(error, "reason") &&
    Predicate.isTagged(error.reason, "TransportError")
  ) {
    return true;
  }

  return (
    Predicate.isTagged(error, "UpstreamError") &&
    Predicate.hasProperty(error, "status") &&
    Schema.is(Schema.Finite)(error.status) &&
    error.status >= 500
  );
};

export const runApi = <A, E>(effect: Effect.Effect<A, E, never>): Promise<A> => {
  const session = untrack(() => authStore());

  return Effect.runPromise(
    effect.pipe(
      Effect.retry({
        schedule: Schedule.exponential("250 millis"),
        times: 3,
        while: transient,
      }),
    ),
  ).catch((error: unknown) => {
    if (Predicate.isTagged(error, "Unauthorized")) {
      setAuthStore((current) =>
        session.status === "authenticated" &&
        current.status === "authenticated" &&
        current.accessToken === session.accessToken
          ? { status: "empty" }
          : current,
      );
      throw new SpotifyUnauthenticatedError();
    }

    throw error;
  });
};

/** What the page says when the stored session has expired. */
const sessionExpiredMessage = "Your session expired. Sign in again.";

/** What the page says when the account cannot use a feature. */
const forbiddenMessage =
  "You don't have access to this. Sign in again or contact support.";

/** What the page says when the requested record is gone. */
const notFoundMessage = "We couldn't find that. It may have been removed.";

/** What the page says when the worker asks the browser to slow down. */
const rateLimitedMessage = "Too many requests. Wait a moment and try again.";

/** What the page says when the worker could not reach its own dependency. */
const serviceUnavailableMessage =
  "The stats service didn't answer. Try again in a moment.";

/** What the page says when the browser could not reach Spotistats at all. */
const unreachableMessage =
  "Couldn't reach Spotistats. Check your connection and try again.";

/** What the page says when the app cannot explain the failure. */
const genericMessage = "Something went wrong. Try again in a moment.";

/**
 * The browsers' wording for a request that never reached the server.
 *
 * Chrome and Edge say "Failed to fetch", Safari "Load failed", and Firefox
 * "NetworkError when attempting to fetch resource." The client usually wraps
 * these in a `TransportError`, but a `fetch` that throws before the wrapper is
 * built still arrives as a plain `TypeError`, so match its wording too.
 */
const networkFailure = /failed to fetch|load failed|networkerror|network error/i;

/** Whether a failed request never produced an HTTP response. */
const transportFailure = (error: unknown): boolean =>
  Predicate.hasProperty(error, "reason") &&
  Predicate.isTagged(error.reason, "TransportError");

/** The HTTP status a failed response carries, when it carries one. */
const responseStatus = (error: unknown): number | null => {
  if (!Predicate.hasProperty(error, "response")) return null;

  const response = error.response;

  if (!Predicate.hasProperty(response, "status")) return null;

  return Schema.is(Schema.Finite)(response.status) ? response.status : null;
};

/**
 * The page's wording for a failed Spotistats worker request.
 *
 * The Effect client fails with structured errors: a response error keeps the
 * status on `response.status`, while errors the worker declares (such as
 * `Forbidden`) decode into tagged values that carry no status. Mapping those
 * to plain-language copy keeps the raw `StatusCode error (502 GET ...)` string,
 * with its request URL, out of the page. Only the wording is used here; the
 * original error still reaches error tracking, where the detail matters.
 */
export function apiFailureMessage(error: unknown): string {
  if (transportFailure(error)) return unreachableMessage;

  // The worker's declared errors are decoded before they reach the page, so
  // they have no HTTP status left to read.
  if (
    Predicate.isTagged(error, "SpotifyUnauthenticatedError") ||
    Predicate.isTagged(error, "Unauthorized")
  ) {
    return sessionExpiredMessage;
  }

  if (Predicate.isTagged(error, "Forbidden")) return forbiddenMessage;

  // The worker answers an upstream failure with a 502, whatever status Spotify
  // gave it, and its own message is technical rather than reader-facing.
  if (Predicate.isTagged(error, "UpstreamError")) {
    return serviceUnavailableMessage;
  }

  const status = responseStatus(error);

  if (status === 401) return sessionExpiredMessage;

  if (status === 403) return forbiddenMessage;

  if (status === 404) return notFoundMessage;

  if (status === 429) return rateLimitedMessage;

  if (status !== null && status >= 500 && status <= 599) {
    return serviceUnavailableMessage;
  }

  // A bare `fetch` rejection can reach here without the client's wrapper.
  if (networkFailure.test(errorMessage(error))) return unreachableMessage;

  return genericMessage;
}

const authorization = () => {
  const store = untrack(() => authStore());

  if (store.status !== "authenticated") throw new SpotifyUnauthenticatedError();

  return store.accessToken;
};

export const accountApi = {
  discoveryHistory: () => runApi(client.account.discoveryHistory({ headers: { authorization: authorization() } })),
  discoveryKnown: (ids: readonly string[]) => runApi(client.account.discoveryKnown({ headers: { authorization: authorization() }, payload: { ids } })),
  status: () => runApi(client.account.status({ headers: { authorization: authorization() } })),
  weeklyAccess: () =>
    runApi(
      client.account.weeklyAccess({ headers: { authorization: authorization() } }),
    ),
  weeklyHistory: (query: WeeklyHistoryQuery) =>
    runApi(
      client.account.weeklyHistory({
        headers: { authorization: authorization() },
        query: {
          tzOffset: query.tzOffset,
          page: query.page,
          limit: query.limit,
        },
      }),
    ),
  weeklyInsights: (weekStart: string, tzOffset: number) =>
    runApi(
      client.account.weeklyInsights({
        headers: { authorization: authorization() },
        params: { weekStart },
        query: { tzOffset },
      }),
    ),
  insights: (query: InsightsQuery) =>
    runApi(
      client.account.insights({
        headers: { authorization: authorization() },
        query: {
          tzOffset: query.tzOffset,
          range: query.range,
          fromMs: query.fromMs ?? undefined,
          toMs: query.toMs ?? undefined,
        },
      }),
    ),
  exportJson: () =>
    runApi(client.account.exportJson({ headers: { authorization: authorization() } })),
  exportCsv: () =>
    runApi(client.account.exportCsv({ headers: { authorization: authorization() } })),
  refresh: () =>
    runApi(client.account.refresh({ headers: { authorization: authorization() } })),
  disable: () =>
    runApi(client.account.disable({ headers: { authorization: authorization() } })),
  deleteData: () =>
    runApi(client.account.deleteData({ headers: { authorization: authorization() } })),
};
