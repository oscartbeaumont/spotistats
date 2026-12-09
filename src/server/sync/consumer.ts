import { Context, Effect, Layer, Option, Stream } from "effect";

import { UpstreamError } from "~/api/errors";

import { Identities, type Identity } from "../db/identities";
import type { ServiceError } from "../services/errors";
import { isServiceId } from "../services/model";
import { MusicServices } from "../services/registry";
import { IdentityTokens } from "../services/tokens";
import { UserStores } from "../userStore/client";
import {
  classifySyncFailure,
  isSyncableService,
  syncIntervalMs,
} from "./policy";

/**
 * One queued sync: read a connection's new history and merge it into the
 * account's UserStore (ARCHITECTURE §4, §6.3).
 *
 * The consumer never throws for an upstream failure. A dead credential marks
 * the connection `reauth_required`, a rate limit schedules a later attempt, and
 * a transient failure records the message so Settings can show it. Only a
 * failure to *record* the outcome escapes, because that is the one case where
 * the queue message must be retried rather than acknowledged.
 */

/**
 * How many pages one run reads before handing back to the cron. A full page is
 * 50 plays for Spotify, so a normal incremental run takes one. The cap stops a
 * first sync from running for minutes; the cursor is saved after the last page,
 * so the next run continues where this one stopped.
 */
export const maxSyncPages = 20;

/** What one sync did, so the worker's tests and logs can tell them apart. */
export type SyncOutcome =
  | {
      readonly _tag: "synced";
      readonly inserted: number;
      readonly duplicates: number;
      readonly pages: number;
    }
  | {
      readonly _tag: "skipped";
      readonly reason:
        | "missing"
        | "not-enabled"
        | "inactive"
        | "disabled"
        | "unsupported";
    }
  | {
      readonly _tag: "failed";
      /** True when the credential died and the connection needs a sign-in. */
      readonly permanent: boolean;
      /** When the next attempt is due, for a retryable failure. */
      readonly retryAt: number | null;
    };

export interface SyncConsumerShape {
  readonly sync: (identityId: string) => Effect.Effect<SyncOutcome, UpstreamError>;
}

/** Reads a Durable Object result, mapping a transport failure to the store. */
const readStore = <A>(
  run: () => PromiseLike<A>,
  message: string,
): Effect.Effect<A, UpstreamError> =>
  Effect.tryPromise({
    try: async () => run(),
    catch: (cause) =>
      new UpstreamError({
        service: "user-store",
        message: `${message}: ${cause instanceof Error ? cause.message : String(cause)}`,
        status: null,
      }),
  });

export interface SyncConsumerOptions {
  /** Injected in tests so the retry schedule is deterministic. */
  readonly now?: () => number;
}

const make = (
  options: SyncConsumerOptions,
): Effect.Effect<
  SyncConsumerShape,
  never,
  Identities | UserStores | IdentityTokens | MusicServices
> =>
  Effect.gen(function* () {
    const identities = yield* Identities;
    const stores = yield* UserStores;
    const tokens = yield* IdentityTokens;
    const music = yield* MusicServices;
    const now = options.now ?? Date.now;

    /** Applies the classified failure to the row, then reports the outcome. */
    const record = (
      identity: Identity,
      error: ServiceError | UpstreamError,
      at: number,
    ): Effect.Effect<SyncOutcome, UpstreamError> => {
      const action = classifySyncFailure({
        service: identity.service,
        error,
        now: at,
        intervalMs: syncIntervalMs(identity.service),
      });

      switch (action.kind) {
        case "skip":
          return Effect.succeed({
            _tag: "skipped",
            reason: "disabled",
          } as const);

        case "reauth":
          return Effect.as(
            identities.setStatus(
              identity.id,
              "reauth_required",
              action.lastError,
              at,
            ),
            {
              _tag: "failed",
              permanent: true,
              retryAt: null,
            } as const,
          );

        case "retry":
          return Effect.as(
            identities.recordSyncFailure(
              identity.id,
              {
                message: action.lastError,
                nextSyncAfter: action.nextSyncAfter,
              },
              at,
            ),
            {
              _tag: "failed",
              permanent: false,
              retryAt: action.nextSyncAfter,
            } as const,
          );
      }
    };

    /** The implementation to call, or why this connection cannot be synced. */
    const resolveService = (identity: Identity) =>
      Effect.gen(function* () {
        // A row naming a service this build does not know, or one that has no
        // history source, is not an error: there is simply nothing to sync.
        if (!isServiceId(identity.service)) {
          return { kind: "unsupported" } as const;
        }

        if (!isSyncableService(identity.service)) {
          return { kind: "unsupported" } as const;
        }

        return yield* music.get(identity.service).pipe(
          Effect.map((service) => ({ kind: "service", service }) as const),
          Effect.catchTags({
            ServiceDisabled: () =>
              Effect.succeed({ kind: "disabled" } as const),
            ServiceNotSupported: () =>
              Effect.succeed({ kind: "unsupported" } as const),
          }),
        );
      });

    /**
     * Streams the pages, writing each one before moving on. The cursor is only
     * saved after the last page, so a crash mid-stream re-reads the window and
     * the UserStore's dedupe absorbs the repeats.
     */
    const sync = (
      identityId: string,
    ): Effect.Effect<SyncOutcome, UpstreamError> =>
      Effect.gen(function* () {
        const identity = yield* identities.byId(identityId);

        // A deleted connection, or one the user turned off, must cost nothing
        // upstream and must not be modified: the row is the user's setting.
        if (identity === null) {
          return { _tag: "skipped", reason: "missing" } as const;
        }

        if (identity.historySync !== "on") {
          return { _tag: "skipped", reason: "not-enabled" } as const;
        }

        if (identity.status !== "active") {
          return { _tag: "skipped", reason: "inactive" } as const;
        }

        const resolved = yield* resolveService(identity);

        // A disabled service is skipped without a write (ARCHITECTURE §9): the
        // flag can come back on and the connection must still be intact.
        if (resolved.kind === "disabled") {
          return { _tag: "skipped", reason: "disabled" } as const;
        }

        if (resolved.kind === "unsupported") {
          return { _tag: "skipped", reason: "unsupported" } as const;
        }

        const service = resolved.service;
        const history = service.history;

        // The capability table says the service has history; this also covers
        // an implementation that forgot to wire the part.
        if (Option.isNone(history)) {
          return { _tag: "skipped", reason: "unsupported" } as const;
        }

        const attempt = Effect.gen(function* () {
          const access = yield* tokens.get(identity);
          const connection = {
            identityId: identity.id,
            externalUserId: identity.externalUserId,
            accessToken: access.accessToken,
            scopes: identity.scopes.split(/\s+/).filter((scope) => scope !== ""),
          };

          let cursor = identity.syncCursor;
          let inserted = 0;
          let duplicates = 0;
          let pages = 0;

          const store = stores.forAccount(identity.accountId);

          yield* history.value
            .fetchSince(connection, identity.syncCursor)
            .pipe(
              Stream.take(maxSyncPages),
              Stream.runForEach((page) =>
                Effect.gen(function* () {
                  pages += 1;

                  if (page.plays.length > 0) {
                    const result = yield* readStore(
                      () =>
                        store.ingest({
                          source: service.id,
                          plays: page.plays,
                        }),
                      "Failed to write the synced plays",
                    );

                    inserted += result.inserted;
                    duplicates += result.duplicates;
                  }

                  // A page with no cursor means "no newer position"; keeping
                  // the previous cursor stops the next run from re-reading
                  // history it already merged. A paged source whose pages run
                  // newest to oldest reports its running maximum on every page,
                  // so the cursor written at the end is the newest play of the
                  // whole read, not the last (oldest) page's.
                  if (page.nextCursor !== null) cursor = page.nextCursor;
                }),
              ),
            );

          const finishedAt = now();

          yield* identities.recordSyncSuccess(
            identity.id,
            {
              cursor,
              nextSyncAfter: finishedAt + syncIntervalMs(identity.service),
            },
            finishedAt,
          );

          return {
            _tag: "synced",
            inserted,
            duplicates,
            pages,
          } as const;
        });

        return yield* Effect.matchEffect(attempt, {
          onSuccess: (outcome) => Effect.succeed(outcome),
          onFailure: (error) => record(identity, error, now()),
        });
      });

    return { sync } satisfies SyncConsumerShape;
  });

/**
 * The consumer is built once per Worker run, so a queued message sees the same
 * service implementations the OAuth routes do. `MusicServices` is provided by
 * the Worker's sync layer with the flags source the cron should use.
 */
export class SyncConsumer extends Context.Service<
  SyncConsumer,
  SyncConsumerShape
>()("spotistats/sync/Consumer") {
  static readonly make = make;

  static readonly layer = (
    options: SyncConsumerOptions = {},
  ): Layer.Layer<
    SyncConsumer,
    never,
    Identities | UserStores | IdentityTokens | MusicServices
  > => Layer.effect(this, this.make(options));
}
