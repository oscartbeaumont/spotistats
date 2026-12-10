import { Effect, Predicate, Schedule, Schema } from "effect";
import { layer as fetchHttpClientLayer } from "effect/http/FetchHttpClient";
import { HttpApiClient } from "effect/http-api";

import { Api } from "~/api";
import type {
  ProfileSettingsPatch,
  StatsRange,
  TopKind,
  TopListSource,
} from "~/api";
import type { BackupParams } from "~/api/backups";
import type { TransferParams } from "~/api/transfers";
import { errorMessage } from "~/lib/errors";

/**
 * The type-safe client for the Spotistats worker, generated from the shared
 * `Api` definition. Success and error types come straight from the server: a
 * renamed field is a compile error, not a silently missing value.
 *
 * Authentication is the HttpOnly session cookie, so requests carry no token.
 * The cookie is sent by the browser on same-origin calls, and the server's
 * Origin check refuses a cross-site mutating request.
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
 * `HttpClientError` with a `TransportError` reason. A single dropped fetch
 * used to reach the error boundary and blank the page, so retry it a few times
 * before treating it as final. Retrying is only safe for reads: a POST that
 * creates a job is not idempotent, so mutations opt out with `retry: "none"`.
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

/**
 * Called when the worker answers 401. The session store subscribes, so an
 * expired cookie signs the browser out exactly once however many requests were
 * in flight.
 */
let unauthorizedHandler: (() => void) | null = null;

export function setUnauthorizedHandler(handler: (() => void) | null): void {
  unauthorizedHandler = handler;
}

export interface RunApiOptions {
  /**
   * "transient" (the default) retries dropped connections and 5xx answers;
   * "none" sends once, for a mutation that must not run twice.
   */
  readonly retry?: "transient" | "none";
}

/** Runs one typed API call, retrying only transport and upstream 5xx failures. */
export const runApi = async <A, E>(
  effect: Effect.Effect<A, E, never>,
  options: RunApiOptions = {},
): Promise<A> => {
  const attempt =
    (options.retry ?? "transient") === "transient"
      ? effect.pipe(
          Effect.retry({
            schedule: Schedule.exponential("250 millis"),
            times: 3,
            while: transient,
          }),
        )
      : effect;

  try {
    return await Effect.runPromise(attempt);
  } catch (error: unknown) {
    if (Predicate.isTagged(error, "Unauthorized")) unauthorizedHandler?.();

    throw error;
  }
};

/** What the page says when the session expired. */
const sessionExpiredMessage = "Your session expired. Sign in again.";

/** What the page says when the account cannot use a feature. */
const forbiddenMessage =
  "You don't have access to this. Sign in again or contact support.";

/** What the page says when the requested record is gone. */
const notFoundMessage = "We couldn't find that. It may have been removed.";

/** What the page says when the worker asks the browser to slow down. */
const rateLimitedMessage = "Too many requests. Wait a moment and try again.";

/**
 * What the page says when the worker could not reach its own dependency.
 *
 * Neutral on purpose: a 5xx does not say which service failed, and naming the
 * wrong one (the stats service for a YouTube write) sends people to fix the
 * wrong thing.
 */
const serviceUnavailableMessage =
  "Spotistats couldn't reach that service right now. Try again in a moment.";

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

  if (Predicate.isTagged(error, "Unauthorized")) return sessionExpiredMessage;

  if (Predicate.isTagged(error, "Forbidden")) return forbiddenMessage;

  // The worker answers an upstream failure with a 502, whatever status the
  // service gave it, and its own message is technical rather than reader-facing.
  if (Predicate.isTagged(error, "UpstreamError")) {
    return serviceUnavailableMessage;
  }

  if (Predicate.isTagged(error, "RateLimited")) {
    return rateLimitedMessage;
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

/** A day as the stats endpoints take it. */
export interface StatsQuery {
  readonly range?: StatsRange;
  readonly from?: string;
  readonly to?: string;
}

export interface TopQuery extends StatsQuery {
  readonly limit?: number;
  readonly offset?: number;
  readonly source?: TopListSource;
}

/**
 * The endpoints the app calls. Every function goes through `runApi`, so the
 * retry, the 401 sign-out and the error wording are shared.
 */
export const api = {
  config: () => runApi(client.config.config()),

  session: () => runApi(client.session.session()),
  logout: () => runApi(client.session.logout()),

  insights: (query: StatsQuery = {}) =>
    runApi(
      client.stats.insights({
        query: {
          range: query.range,
          from: query.from,
          to: query.to,
        },
      }),
    ),

  top: (kind: TopKind, query: TopQuery = {}) =>
    runApi(
      client.stats.top({
        params: { kind },
        query: {
          range: query.range,
          from: query.from,
          to: query.to,
          limit: query.limit,
          offset: query.offset,
          source: query.source,
        },
      }),
    ),

  recent: (limit?: number) =>
    runApi(
      client.stats.recent({
        query: { limit },
      }),
    ),

  /** The public share page's live view, polled while it stays open. */
  publicProfile: (username: string) =>
    runApi(client.profile.publicProfile({ params: { username } })),

  /** Real portraits for the Top music artist rows, lazily and cached. */
  artistImages: (input: { names: string[] }) =>
    runApi(client.stats.artistImages({ payload: { names: input.names } })),

  weeks: (query: { cursor?: string; limit?: number } = {}) =>
    runApi(
      client.stats.weeks({
        query: {
          cursor: query.cursor,
          limit: query.limit,
        },
      }),
    ),

  week: (weekStart: string) =>
    runApi(client.stats.week({ params: { weekStart } })),

  exportJson: () => runApi(client.stats.exportJson()),
  exportCsv: () => runApi(client.stats.exportCsv()),

  profile: () => runApi(client.profile.profile()),
  updateProfile: (patch: ProfileSettingsPatch) =>
    runApi(client.profile.updateProfile({ payload: patch })),
  claimUsername: (username: string) =>
    runApi(client.profile.claimUsername({ payload: { username } }), {
      retry: "none",
    }),
  /** Releases the account's name as a 30-day hold; the account stays. */
  unsetUsername: () =>
    runApi(client.profile.unsetUsername(), {
      retry: "none",
    }),
  usernameAvailable: (name: string) =>
    runApi(client.profile.usernameAvailable({ params: { name } })),

  connections: () => runApi(client.connections.list()),
  syncConnection: (id: string) =>
    runApi(client.connections.sync({ params: { id } })),
  setConnectionSync: (id: string, historySync: "on" | "off") =>
    runApi(client.connections.update({ params: { id }, payload: { historySync } })),
  disconnect: (id: string, deleteHistory: boolean) =>
    runApi(
      client.connections.disconnect({
        params: { id },
        query: { deleteHistory: deleteHistory ? "true" : "false" },
      }),
    ),

  deleteAccount: (confirm: string) =>
    runApi(client.profile.deleteAccount({ query: { confirm } }), {
      retry: "none",
    }),

  /** Clears listening history but keeps the account and its connections. */
  clearHistory: () =>
    runApi(client.profile.clearHistory(), {
      retry: "none",
    }),

  // The merge screen previews both accounts from the signed offer and then
  // starts the job; the offer is the only credential either call needs.
  mergePreview: (offer: string) =>
    runApi(client["account-merge"].preview({ query: { offer } })),
  merge: (offer: string) =>
    runApi(client["account-merge"].merge({ payload: { offer } }), {
      retry: "none",
    }),

  // The Library hub (T31). Jobs are the page's one source of truth: a backup,
  // restore, import and transfer all appear in the same list.
  jobs: (limit?: number) =>
    runApi(client.jobs.list({ query: { limit } })),
  job: (id: string) => runApi(client.jobs.get({ params: { id } })),
  cancelJob: (id: string) => runApi(client.jobs.cancel({ params: { id } })),
  backup: (params: BackupParams) =>
    runApi(client.backups.create({ payload: params }), { retry: "none" }),
  restore: (params: TransferParams) =>
    runApi(client.transfers.create({ payload: params }), { retry: "none" }),
  lastfmBackfill: (identityId?: string) =>
    runApi(client.imports.lastfmBackfill({ payload: { identityId } }), {
      retry: "none",
    }),
} as const;
