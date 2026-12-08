import { Effect } from "effect";
import type { HttpServerRequest } from "effect/http/HttpServerRequest";
import { HttpApiBuilder, HttpApiError } from "effect/http-api";

import {
  Api,
  RateLimited,
  type RefreshResult,
  type UpstreamError,
} from "~/api";

import { Identities } from "../db/identities";
import { Flags, serviceFlagKey, type FlagsSource } from "../flags";
import {
  createRateLimiter,
  type RateLimiter,
} from "../rateLimit";
import { isServiceId } from "../services/model";
import { isSyncableService, manualRefreshIntervalMs } from "../sync/policy";
import { SyncQueue } from "../sync/scheduler";

/**
 * `POST /api/connections/:id/sync` (T13, ARCHITECTURE §12).
 *
 * The signed-in account arrives through `resolveAccount`, the hook the stats
 * and profile groups take. The endpoint only queues work: the consumer does
 * the upstream call, so a slow provider never holds a browser request open and
 * closing the tab cannot lose the fetch.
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

    return yield* flags.isEnabled(serviceFlagKey(service));
  }).pipe(Effect.provide(Flags.layer(source, accountId)));

export const ConnectionsGroupLive = <R = never>(
  source: FlagsSource,
  resolveAccount: ConnectionsAccountResolver<R>,
  limiter: RateLimiter = manualRefreshLimiter,
) =>
  HttpApiBuilder.group(Api, "connections", (handlers) =>
    handlers.handle("sync", ({ request, params }) =>
      Effect.gen(function* () {
        const accountId = yield* resolveAccount(request);
        const identities = yield* Identities;
        const identity = yield* identities.byId(params.id);

        // Another account's connection is indistinguishable from one that does
        // not exist, so the route never confirms it.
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
