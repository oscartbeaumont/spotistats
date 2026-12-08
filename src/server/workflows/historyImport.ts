import {
  WorkflowEntrypoint,
  type WorkflowEvent,
  type WorkflowStep,
} from "cloudflare:workers";
import { Effect, Layer, Result } from "effect";

import type { LastfmBackfillJob } from "~/api/imports";
import type { JobEvent } from "~/api/jobs";

import { decryptToken } from "../crypto";
import { DatabaseLive } from "../db";
import { Identities } from "../db/identities";
import { CloudflareEnvLive, type Env } from "../env";
import { Upstream } from "../limiter/client";
import type { ServiceConnection } from "../services/MusicService";
import {
  BackfillFailure,
  runBackfill,
  type BackfillIo,
  type BackfillStep,
} from "../services/lastfm/backfill";
import { lastfmClient } from "../services/lastfm/client";
import { UserStores, UserStoresLive } from "../userStore/client";
import { runImportJob } from "./importJob";

/**
 * Server-side history imports (ARCHITECTURE §7.4, T14).
 *
 * A Last.fm backfill is a long walk over the account's scrobbles, so it runs
 * here rather than in a request: the browser can close, the job is the source
 * of truth, and every page is a cached Workflow step. The orchestration itself
 * lives in `services/lastfm/backfill.ts` so its ordering and resume behaviour
 * are testable without the platform.
 */

/** The fields a tagged failure exposes; everything else is opaque. */
interface FailureFields {
  readonly message?: unknown;
  readonly _tag?: unknown;
}

const isFailure = (value: unknown): value is FailureFields =>
  typeof value === "object" && value !== null;

/** Turns a typed failure or a thrown value into a message a person can read. */
const describe = (cause: unknown): string => {
  if (cause instanceof Error) return cause.message;

  if (isFailure(cause)) {
    const tag = typeof cause._tag === "string" ? cause._tag : null;
    const message =
      typeof cause.message === "string" ? cause.message : null;

    return message ?? tag ?? "unknown failure";
  }

  return String(cause);
};

/** The tag of a declared failure, when the value carries one. */
const tagOf = (cause: unknown): string | null =>
  isFailure(cause) && typeof cause._tag === "string" ? cause._tag : null;

/** A failure that keeps the declared tag, so the caller can act on the kind. */
const serviceFailure = (action: string, cause: unknown): BackfillFailure => {
  const message = `${action}: ${describe(cause)}`;
  const tag = tagOf(cause);

  return tag === null
    ? new BackfillFailure({ message })
    : new BackfillFailure({ message, tag });
};

export class HistoryImportWorkflow extends WorkflowEntrypoint<Env> {
  /**
   * Sends one event to the job's hub. Progress must never fail the import: a
   * hub that cannot be reached is logged, and the next event carries the
   * current state anyway.
   */
  private async publish(jobId: string, event: JobEvent): Promise<void> {
    try {
      const namespace = this.env.JOB_HUB;

      await namespace.get(namespace.idFromName(jobId)).publish(event);
    } catch (cause) {
      console.error(`Could not publish ${event.type} for ${jobId}`, cause);
    }
  }

  private program(
    jobId: string,
    job: LastfmBackfillJob,
    step: WorkflowStep,
  ): Effect.Effect<void, BackfillFailure> {
    const env = this.env;
    // Opening D1 cannot fail for a reason the job could act on; a layer
    // construction failure is a deployment defect, not a failed import.
    const database = Layer.orDie(DatabaseLive(env.DB));
    const repositories = Identities.layer.pipe(Layer.provide(database));
    const stores = UserStoresLive.pipe(
      Layer.provide(CloudflareEnvLive(env)),
    );
    const layer = Layer.mergeAll(repositories, stores);

    const publish = (event: JobEvent) => this.publish(jobId, event);

    /**
     * The platform step, with a bounded retry for transient upstream errors.
     * A run that dies (a Worker restart, a deploy) is replayed by Workflows,
     * and every finished step returns its cached result instead of fetching
     * and writing the page again.
     */
    const workflowStep: BackfillStep = {
      do: (name, run) =>
        Effect.tryPromise({
          try: () =>
            step.do(
              name,
              {
                retries: { limit: 3, delay: "5 seconds", backoff: "exponential" },
              },
              () => Effect.runPromise(run()),
            ),
          catch: (cause) =>
            new BackfillFailure({
              message: `${name}: ${describe(cause)}`,
            }),
        }),
    };

    return Effect.gen(function* () {
      const identities = yield* Identities;
      const userStores = yield* UserStores;
      const identity = yield* identities.byId(job.identityId).pipe(
        Effect.mapError(
          (error) =>
            new BackfillFailure({
              message: `Could not read the Last.fm connection: ${error.message}`,
            }),
        ),
      );

      if (identity === null || identity.service !== "lastfm") {
        return yield* new BackfillFailure({
          message: "The Last.fm connection no longer exists.",
        });
      }

      if (identity.accessTokenEnc === null) {
        return yield* new BackfillFailure({
          message: "The Last.fm connection has no session key.",
        });
      }

      const sessionKey = yield* decryptToken(
        env.TOKEN_ENCRYPTION_KEY,
        identity.accessTokenEnc,
      ).pipe(
        Effect.catchTags({
          CryptoKeyInvalid: (error) =>
            Effect.fail(
              new BackfillFailure({
                message: `TOKEN_ENCRYPTION_KEY is invalid: ${error.message}`,
              }),
            ),
          CryptoUnsupportedVersion: () =>
            Effect.fail(
              new BackfillFailure({
                message: "The stored Last.fm session key uses an unknown scheme.",
              }),
            ),
          CryptoDecryptFailed: () =>
            Effect.fail(
              new BackfillFailure({
                message: "The stored Last.fm session key could not be decrypted.",
              }),
            ),
        }),
      );

      const connection: ServiceConnection = {
        identityId: identity.id,
        externalUserId: identity.externalUserId,
        accessToken: sessionKey,
        scopes: identity.scopes.split(" ").filter((scope) => scope !== ""),
      };
      const client = lastfmClient({
        apiKey: env.LASTFM_API_KEY,
        sharedSecret: env.LASTFM_SHARED_SECRET,
        upstream: Upstream.make(env),
      });

      const markReauth = (message: string) =>
        identities
          .setStatus(identity.id, "reauth_required", message, Date.now())
          .pipe(
            Effect.mapError(
              (error) =>
                new BackfillFailure({
                  message: `Could not mark the connection for re-authorisation: ${error.message}`,
                }),
            ),
          );

      /*
       * Prove the session key before walking hundreds of pages. A revoked key
       * is the one failure worth recording on the connection, and discovering
       * it on page one of four thousand would waste the whole run. Every other
       * failure is left to the page reads, which report it with context.
       */
      const checked = yield* Effect.result(client.userInfo(sessionKey));

      if (
        Result.isFailure(checked) &&
        checked.failure._tag === "ServiceUnauthorized"
      ) {
        yield* markReauth(checked.failure.message);

        return yield* new BackfillFailure({
          message: checked.failure.message,
          tag: "ServiceUnauthorized",
        });
      }

      const io: BackfillIo = {
        firstPage: () => {
          // Captured once and stored in the plan's step result, so every page
          // and every replay reads the same window. Without it, each new
          // scrobble shifts page boundaries and drops the edges.
          const to = Math.floor(Date.now() / 1000);

          return client
            .recent(connection, { page: 1, to, priority: "bulk" })
            .pipe(
              Effect.map((page) => ({
                totalPages: page.totalPages,
                total: page.total,
                newestUts: page.newestUts,
                to,
              })),
              Effect.mapError((error) =>
                serviceFailure("Could not read the Last.fm history", error),
              ),
            );
        },
        page: (page, to) =>
          client.recent(connection, { page, to, priority: "bulk" }).pipe(
            Effect.map((read) => ({ plays: read.plays })),
            Effect.mapError((error) =>
              serviceFailure(
                `Could not read Last.fm scrobbles page ${page}`,
                error,
              ),
            ),
          ),
        ingest: (plays) =>
          Effect.tryPromise({
            try: () =>
              userStores.forAccount(identity.accountId).ingest({
                source: "lastfm",
                plays,
              }),
            catch: (cause) =>
              new BackfillFailure({
                message: `Could not write the scrobbles: ${describe(cause)}`,
              }),
          }),
        publish: (event) =>
          Effect.tryPromise({
            try: () => publish(event),
            catch: () => undefined,
          }).pipe(Effect.ignore),
        advance: (cursor) => {
          if (cursor === null) return Effect.void;

          const now = Date.now();

          // Next sync is due immediately: the backfill ends where incremental
          // history should start, and the cron decides when to run it.
          return identities
            .recordSyncSuccess(
              identity.id,
              { cursor, nextSyncAfter: now },
              now,
            )
            .pipe(
              Effect.mapError(
                (error) =>
                  new BackfillFailure({
                    message: `Could not store the sync cursor: ${error.message}`,
                  }),
              ),
              Effect.asVoid,
            );
        },
      };

      return yield* runBackfill(io, workflowStep).pipe(Effect.asVoid);
    }).pipe(Effect.provide(layer));
  }

  async run(
    event: Readonly<WorkflowEvent<unknown>>,
    step: WorkflowStep,
  ): Promise<void> {
    await runImportJob(event.payload, {
      runLastfm: async (job) => {
        try {
          await Effect.runPromise(this.program(event.instanceId, job, step));
        } catch (failure) {
          console.error(`Last.fm backfill ${event.instanceId} failed`, failure);

          await this.publish(event.instanceId, {
            type: "failed",
            error: describe(failure),
          });
        }
      },
      fail: (error) => this.publish(event.instanceId, { type: "failed", error }),
    });
  }
}
