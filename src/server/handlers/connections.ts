import { Effect, Schema } from "effect";
import type { HttpServerRequest } from "effect/http/HttpServerRequest";
import { HttpApiBuilder, HttpApiError } from "effect/http-api";

import {
  Api,
  RateLimited,
  UpstreamError,
  type Connection,
  type ConnectionsView,
  type DisconnectResult,
  type RefreshResult,
} from "~/api";

import { identityView } from "../api";
import { Identities, type Identity } from "../db/identities";
import { Flags, type FlagsSource } from "../flags";
import {
  createRateLimiter,
  type RateLimiter,
} from "../rateLimit";
import { isServiceId } from "../services/model";
import { isSyncableService, manualRefreshIntervalMs } from "../sync/policy";
import { SyncQueue } from "../sync/scheduler";
import { UserStores } from "../userStore/client";
import type { UserStore } from "../userStore/UserStore";

/**
 * The connections routes (T13 refresh, T33 Settings).
 *
 * The signed-in account arrives through `resolveAccount`, the hook the stats
 * and profile groups take. A connection belonging to somebody else is a 404
 * rather than a 403: the routes never confirm that another account's
 * connection exists.
 */

export type ConnectionsAccountResolver<R = never> = (
  request: HttpServerRequest,
) => Effect.Effect<string, HttpApiError.Unauthorized | UpstreamError, R>;

/**
 * One manual refresh a minute per connection. The limiter is per isolate, as
 * the username lookup's is; a repeated click is what it stops, and the queue
 * consumer is idempotent if two isolates accept one at the same moment.
 */
export const manualRefreshLimiter = createRateLimiter({
  limit: 1,
  windowMs: manualRefreshIntervalMs,
});

/** The flag check, scoped to this handler call's account. */
const serviceEnabled = (
  source: FlagsSource,
  accountId: string,
  service: string,
): Effect.Effect<boolean> =>
  Effect.gen(function* () {
    if (!isServiceId(service)) return false;

    const flags = yield* Flags;

    return yield* flags.isServiceEnabled(service);
  }).pipe(Effect.provide(Flags.layer(source, accountId)));

/** An internal wrapper so the store's cause stays typed until it is logged. */
class ConnectionStoreFailed extends Schema.TaggedError<
  ConnectionStoreFailed,
  { readonly brand: unique symbol }
>()("ConnectionStoreFailed", {
  message: Schema.String,
  cause: Schema.String,
}) {}

/**
 * A store failure is an outage, not a missing connection.
 *
 * The cause goes to the Worker log; the response carries only the action, so a
 * Durable Object rejection cannot name internal ids or SQL in a 502.
 */
const attempt = <A>(
  action: string,
  run: () => PromiseLike<A>,
): Effect.Effect<A, UpstreamError> =>
  Effect.tryPromise({
    try: async () => run(),
    catch: (cause) =>
      new ConnectionStoreFailed({
        message: action,
        cause: cause instanceof Error ? cause.message : String(cause),
      }),
  }).pipe(
    Effect.tapError((error) =>
      Effect.logWarning(`${error.message}: ${error.cause}`),
    ),
    Effect.mapError(
      (error) =>
        new UpstreamError({
          service: "database",
          message: error.message,
          status: null,
        }),
    ),
  );

/**
 * How many plays one service contributed.
 *
 * Only that service's own rows count: a file import is a different source, so
 * disconnecting Spotify never deletes history imported from a file.
 */
const playCount = (
  stub: DurableObjectStub<UserStore>,
  service: string,
): Effect.Effect<number, UpstreamError> =>
  attempt("Failed to count the connection's plays", async () => {
    const counts = await stub.counts();

    return counts.bySource
      .filter((entry) => entry.source === service)
      .reduce((total, entry) => total + entry.plays, 0);
  });

/** The wire shape of one connection, with its source's play count. */
const connectionOf = (
  stub: DurableObjectStub<UserStore>,
  identity: Identity,
): Effect.Effect<Connection | null, UpstreamError> =>
  Effect.gen(function* () {
    const view = identityView(identity);

    if (view === null) return null;

    return { identity: view, plays: yield* playCount(stub, identity.service) };
  });

/** The owned connection, or the 404 the routes answer for anything else. */
const owned = (accountId: string, id: string) =>
  Effect.gen(function* () {
    const identities = yield* Identities;
    const identity = yield* identities.byId(id);

    return identity !== null && identity.accountId === accountId
      ? identity
      : null;
  });

export const ConnectionsGroupLive = <R = never>(
  source: FlagsSource,
  resolveAccount: ConnectionsAccountResolver<R>,
  limiter: RateLimiter = manualRefreshLimiter,
) =>
  HttpApiBuilder.group(Api, "connections", (handlers) =>
    handlers
      .handle("list", ({ request }) =>
        Effect.gen(function* () {
          const accountId = yield* resolveAccount(request);
          const identities = yield* Identities;
          const stores = yield* UserStores;
          const stub = stores.forAccount(accountId);
          const rows = yield* identities.listByAccount(accountId);
          const connections: Array<Connection> = [];

          for (const row of rows) {
            const view = yield* connectionOf(stub, row);

            if (view !== null) connections.push(view);
          }

          return { connections } satisfies ConnectionsView;
        }),
      )
      .handle("update", ({ request, params, payload }) =>
        Effect.gen(function* () {
          const accountId = yield* resolveAccount(request);
          const identity = yield* owned(accountId, params.id);

          if (identity === null) return yield* new HttpApiError.NotFound({});

          // Turning history on for a connection that cannot read it (a dead
          // credential, a service with no history) would show a switch that
          // never does anything; the UI disables it, and the server refuses it.
          if (
            payload.historySync === "on" &&
            (identity.status !== "active" ||
              !isSyncableService(identity.service))
          ) {
            return yield* new HttpApiError.Conflict({});
          }

          const identities = yield* Identities;
          const at = Date.now();

          yield* identities.setHistorySync(
            identity.id,
            payload.historySync,
            payload.historySync === "on" ? at : null,
            at,
          );

          // The first sync should not wait for the quarter-hourly cron (and
          // its spread) after someone opts in: the open Overview poll is what
          // records the first plays. Only a real transition queues, so a
          // repeated "on" write stays idempotent. A queue failure must not
          // undo the saved setting; the cron remains the fallback.
          if (payload.historySync === "on" && identity.historySync !== "on") {
            const queue = yield* SyncQueue;

            yield* queue.enqueue([identity.id]).pipe(
              Effect.catch((error) =>
                Effect.logWarning(
                  `Could not enqueue the first sync for connection ${identity.id}: ${error.message}`,
                ).pipe(Effect.as(0)),
              ),
              Effect.asVoid,
            );
          }

          const fresh = yield* identities.byId(identity.id);
          const stores = yield* UserStores;
          const view =
            fresh === null
              ? null
              : yield* connectionOf(stores.forAccount(accountId), fresh);

          if (view === null) return yield* new HttpApiError.NotFound({});

          return view;
        }),
      )
      .handle("disconnect", ({ request, params, query }) =>
        Effect.gen(function* () {
          const accountId = yield* resolveAccount(request);
          const identity = yield* owned(accountId, params.id);

          if (identity === null) return yield* new HttpApiError.NotFound({});

          const identities = yield* Identities;
          const all = yield* identities.listByAccount(accountId);

          // The last connection is how the account signs in; removing it would
          // lock the person out of their own history.
          if (all.length <= 1) return yield* new HttpApiError.Conflict({});

          const stores = yield* UserStores;
          const stub = stores.forAccount(accountId);
          let deletedPlays = 0;

          const service = identity.service;

          if (query.deleteHistory === "true" && isServiceId(service)) {
            deletedPlays = yield* attempt(
              "Failed to delete the connection's plays",
              async () => (await stub.deleteSource(service)).deleted,
            );
          }

          yield* identities.remove(identity.id);

          return { deletedPlays } satisfies DisconnectResult;
        }),
      )
      .handle("sync", ({ request, params }) =>
        Effect.gen(function* () {
          const accountId = yield* resolveAccount(request);
          const identities = yield* Identities;
          const identity = yield* identities.byId(params.id);

          if (identity === null || identity.accountId !== accountId) {
            return yield* new HttpApiError.NotFound({});
          }

          // A disabled service hides its routes; a service with no history
          // source has nothing a refresh could fetch.
          if (
            !isSyncableService(identity.service) ||
            !(yield* serviceEnabled(source, accountId, identity.service))
          ) {
            return yield* new HttpApiError.NotFound({});
          }

          // "Refresh" fetches now; it does not turn syncing on or override a
          // connection that is waiting for a new sign-in.
          if (identity.historySync !== "on" || identity.status !== "active") {
            return yield* new HttpApiError.Conflict({});
          }

          const decision = limiter.check(identity.id);

          if (!decision.allowed) {
            return yield* new RateLimited({
              retryAfterMs: decision.retryAfterMs,
            });
          }

          const queue = yield* SyncQueue;
          yield* queue.enqueue([identity.id]);

          return { queued: true } satisfies RefreshResult;
        }),
      ),
  );
