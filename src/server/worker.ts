import { Effect, type Layer, Option, Schema } from "effect";
import type { ConfigError } from "effect/Config";

import { isClientCredentialFailure, reauthMessage } from "~/lib/authorization";

import { isMaintenanceOn } from "./maintenance";
import { ProfileService } from "./profiles";
import { Tracking } from "./tracking";

/**
 * The Worker's queue and cron handlers.
 *
 * The page renderer and the service layer are passed in, so the handlers can be
 * tested without loading the Vite virtual modules or the Cloudflare bindings.
 */

/** The body the sync producer sends for one account. */
const SyncMessage = Schema.Struct({ spotifyUserId: Schema.String });

const decodeSyncMessage = Schema.decodeUnknownOption(SyncMessage);

const syncUserId = (message: Message): string | null =>
  Option.getOrNull(
    decodeSyncMessage(message.body).pipe(
      Option.map((body) => body.spotifyUserId),
    ),
  );

/**
 * A Spotify status that will not succeed on retry. 400 is deliberately absent:
 * a rejected *request* is not a rejected *authorization*, and disabling the
 * account over one would demand a reconnect that cannot fix it. Rejections from
 * the token endpoint arrive as `SpotifyAuthRejected` instead.
 */
const permanent = (status: number | null) => status === 401 || status === 403;

/**
 * The daily trigger's schedule, matching `cloudflare.config.ts`. `scheduled`
 * runs for every trigger, so the pattern is how the handler tells them apart.
 */
export const dailyMaintenanceCron = "17 3 * * *";

export interface WorkerDependencies {
  /** Everything the handlers need: the sync loop and the daily sweep. */
  readonly services: Layer.Layer<Tracking | ProfileService, ConfigError>;
  readonly handleRequest: (request: Request) => Promise<Response>;
  /** The raw `MAINTENANCE_MODE` var, read per handler call. */
  readonly maintenanceMode: () => string | undefined;
}

export function createWorker(dependencies: WorkerDependencies) {
  return {
    async fetch(request: Request): Promise<Response> {
      return dependencies.handleRequest(request);
    },

    async scheduled(controller: ScheduledController): Promise<void> {
      // A cutover is exactly the moment a sync would race the migration and
      // write to a database that is being exported, so the cron is a no-op
      // until the switch is back off.
      if (isMaintenanceOn(dependencies.maintenanceMode())) return;

      await Effect.runPromise(
        Effect.gen(function* () {
          if (controller.cron === dailyMaintenanceCron) {
            const profiles = yield* ProfileService;

            yield* profiles.releaseExpired;

            return;
          }

          const tracking = yield* Tracking;
          yield* tracking.disableInactive;
          yield* tracking.enqueueDue(100);
        }).pipe(Effect.provide(dependencies.services), Effect.orDie),
      );
    },

    async queue(batch: MessageBatch<unknown>): Promise<void> {
      if (isMaintenanceOn(dependencies.maintenanceMode())) {
        // Acknowledging a message would drop the sync, so hand each one back
        // for a retry. Anything that exhausts its retries before the window
        // ends is picked up by the cron once maintenance is off again.
        for (const message of batch.messages) message.retry();

        return;
      }

      await Effect.runPromise(
        Effect.forEach(
          batch.messages,
          (message) => {
            const id = syncUserId(message);

            if (!id) return Effect.void;

            return Effect.gen(function* () {
              const tracking = yield* Tracking;
              yield* Effect.catchCause(
                Effect.catchTags(tracking.sync(id), {
                  // The token endpoint refused the stored authorization, which is
                  // the one failure a reconnect fixes. Log it, because a systemic
                  // cause (a rotated client secret) hits every account at once.
                  SpotifyAuthRejected: (error) =>
                    Effect.gen(function* () {
                      console.error(
                        `Spotify rejected the authorization for ${id}: ${error.message}`,
                      );

                      if (isClientCredentialFailure(error.message)) {
                        // Not the user's problem, so do not make it the user's
                        // job: keep the account enabled and retry once it is fixed.
                        yield* tracking.recordSyncFailure(
                          id,
                          `spotify: ${error.message}`,
                          null,
                        );

                        return;
                      }

                      yield* tracking.requireReauth(id, reauthMessage(error.message));
                    }),
                  SpotifyUnauthorized: () =>
                    tracking.requireReauth(id, reauthMessage()),
                  UpstreamError: (error) =>
                    permanent(error.status)
                      ? tracking.requireReauth(
                          id,
                          `Spotify rejected the sync (${error.status}). Reconnect Spotify stats.`,
                        )
                      : tracking.recordSyncFailure(
                          id,
                          `${error.service}: ${error.message}`,
                          error.status === 429 ? 60 : null,
                        ),
                }),
                // A failure while recording the failure must not abort the batch
                // or silently acknowledge a message with no persisted retry.
                (cause) =>
                  Effect.sync(() => {
                    console.error(`Spotify sync failed for ${id}`, cause);
                    message.retry();
                  }),
              );
            });
          },
          { concurrency: 10 },
        ).pipe(Effect.provide(dependencies.services)),
      );
    },
  } satisfies ExportedHandler<Env>;
}
