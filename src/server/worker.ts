import { Effect, type Layer } from "effect";
import type { ConfigError } from "effect/Config";

import { isMaintenanceOn } from "./maintenance";
import { SyncConsumer } from "./sync/consumer";
import { DailyMaintenance } from "./sync/daily";
import { decodeSyncMessage, SyncScheduler } from "./sync/scheduler";

/**
 * The Worker's queue and cron handlers.
 *
 * The page renderer and the service layer are passed in, so the handlers can be
 * tested without loading the Vite virtual modules or the Cloudflare bindings.
 * The sync logic itself lives in `./sync`; this module only routes a trigger
 * to it and decides what a retry means.
 */

/**
 * The daily trigger's schedule, matching `cloudflare.config.ts`. `scheduled`
 * runs for every trigger, so the pattern is how the handler tells them apart.
 */
export const dailyMaintenanceCron = "17 3 * * *";

export interface WorkerDependencies {
  /** Everything the handlers need: the fan-out, the consumer and the sweep. */
  readonly services: Layer.Layer<
    SyncScheduler | SyncConsumer | DailyMaintenance,
    ConfigError
  >;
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
            const daily = yield* DailyMaintenance;
            const report = yield* daily.run;

            // One line a night keeps the sweep visible without logging on
            // every run; a quiet night logs nothing.
            if (
              report.paused > 0 ||
              report.flagged > 0 ||
              report.jobsRemoved > 0 ||
              report.hubsRemoved > 0 ||
              report.usernamesReleased > 0 ||
              report.sessionsRemoved > 0 ||
              report.oauthStatesRemoved > 0
            ) {
              console.log("Daily maintenance", report);
            }

            return;
          }

          const scheduler = yield* SyncScheduler;
          yield* scheduler.enqueueDue;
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
            const identityId = decodeSyncMessage(message.body);

            // A body this build does not understand (an older deployment, a
            // hand-published test) can never succeed, so let it be acked.
            if (identityId === null) return Effect.void;

            return Effect.gen(function* () {
              const consumer = yield* SyncConsumer;

              yield* consumer
                .sync(identityId)
                .pipe(
                  Effect.tap((outcome) =>
                    outcome._tag === "failed" && outcome.retryAt !== null
                      ? Effect.sync(() =>
                          console.warn(
                            `Sync for ${identityId} failed; retrying at ${new Date(outcome.retryAt ?? 0).toISOString()}`,
                          ),
                        )
                      : Effect.void,
                  ),
                  // A failure here is the failure to *record* the outcome,
                  // which is the one case the queue must retry: everything the
                  // consumer can declare has already been written to D1.
                  Effect.catchCause((cause) =>
                    Effect.sync(() => {
                      console.error(`Sync for ${identityId} could not be recorded`, cause);
                      message.retry();
                    }),
                  ),
                );
            });
          },
          { concurrency: 10 },
        ).pipe(Effect.provide(dependencies.services)),
      );
    },
  } satisfies ExportedHandler<Env>;
}
