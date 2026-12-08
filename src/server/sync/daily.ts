import { Context, Effect, Layer } from "effect";

import { UpstreamError } from "~/api/errors";

import { Identities, type Identity } from "../db/identities";
import { Jobs } from "../db/jobs";
import { OAuthStates } from "../db/oauthStates";
import { Sessions } from "../db/sessions";
import { Flags, type FlagsSource } from "../flags";
import { JobHubs } from "../jobs/hub";
import type { MusicService } from "../services/MusicService";
import { MusicServices } from "../services/registry";
import { ProfileService } from "../profiles";
import {
  autoPauseAfterMs,
  finishedJobRetentionMs,
  reauthWarningLeadMs,
  refreshlessServices,
} from "./policy";

/**
 * The nightly maintenance sweep (T13, ARCHITECTURE §2).
 *
 * Six jobs the quarter-hourly cron has no business doing: pause dormant
 * connections, warn about a credential that is about to lapse, free expired
 * usernames, delete finished jobs, and sweep expired sessions and OAuth
 * states. The parts run in sequence, and a failure fails the whole sweep so
 * the next night retries it as a unit; the one exception is clearing a job's
 * hub, which is a cache and only logged.
 *
 * A service that is switched off is skipped by cron and left exactly as it
 * is (ARCHITECTURE §9): the pause and the expiry warning are intersected with
 * the enabled services before either writes anything.
 */

/** What one sweep did; the worker logs it and the tests assert it. */
export interface DailyReport {
  readonly paused: number;
  readonly flagged: number;
  readonly usernamesReleased: number;
  readonly jobsRemoved: number;
  readonly hubsRemoved: number;
  readonly sessionsRemoved: number;
  readonly oauthStatesRemoved: number;
}

export interface DailyMaintenanceShape {
  readonly run: Effect.Effect<DailyReport, UpstreamError>;
}

export interface DailyMaintenanceOptions {
  /** The Worker's flags source; the sweep asks which services are on. */
  readonly source: FlagsSource;
  /** The implementations this build ships; flags decide which are on. */
  readonly services: readonly MusicService[];
  /** Injected in tests so the 183-day and 90-day cutoffs are deterministic. */
  readonly now?: () => number;
}

const log = (message: string, cause: unknown) =>
  Effect.sync(() => {
    console.error(message, cause);
  });

/** The date a user can understand, without the time no one needs. */
const dayOf = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

const expiryWarning = (identity: Identity): string =>
  `${identity.service} sign-in expires on ${dayOf(identity.accessExpiresAt ?? 0)}. Reconnect to keep syncing.`;

const make = (
  options: DailyMaintenanceOptions,
): Effect.Effect<
  DailyMaintenanceShape,
  never,
  | Identities
  | Jobs
  | JobHubs
  | ProfileService
  | MusicServices
  | OAuthStates
  | Sessions
> =>
  Effect.gen(function* () {
    const identities = yield* Identities;
    const jobs = yield* Jobs;
    const hubs = yield* JobHubs;
    const profiles = yield* ProfileService;
    const music = yield* MusicServices;
    const sessions = yield* Sessions;
    const oauthStates = yield* OAuthStates;
    const now = options.now ?? Date.now;

    /**
     * Flags a credential the server cannot refresh. Sync stops now rather than
     * silently at expiry, which is the point of the warning: a week is enough
     * notice for Settings to ask, and a late reconnect costs no history
     * because the cursor is retained.
     */
    const flagExpiring = (
      services: readonly Identity["service"][],
      at: number,
    ) =>
      Effect.gen(function* () {
        const expiring = yield* identities.expiringAccessTokens(
          services,
          at + reauthWarningLeadMs,
        );

        let flagged = 0;

        for (const identity of expiring) {
          const written = yield* identities.setStatus(
            identity.id,
            "reauth_required",
            expiryWarning(identity),
            at,
          );

          if (written) flagged += 1;
        }

        return flagged;
      });

    /**
     * Removes the JobHub behind each job the sweep deletes. The hub is a
     * cache, so a failure is logged rather than failing the sweep; a stale
     * object only costs storage.
     */
    const removeHubs = (jobIds: readonly string[]) =>
      Effect.gen(function* () {
        let removed = 0;

        for (const jobId of jobIds) {
          const done = yield* Effect.tryPromise({
            try: () => hubs.forJob(jobId).delete(),
            catch: (cause) =>
              new UpstreamError({
                service: "job-hub",
                message: `Could not clear the job hub for ${jobId}: ${
                  cause instanceof Error ? cause.message : String(cause)
                }`,
                status: null,
              }),
          }).pipe(
            Effect.as(true),
            Effect.catch((error) =>
              log(`Could not clear the job hub for ${jobId}`, error).pipe(
                Effect.as(false),
              ),
            ),
          );

          if (done) removed += 1;
        }

        return removed;
      });

    const run = Effect.gen(function* () {
      const at = now();
      const enabled = yield* music.enabled();

      // Both sweeps below write to identity rows, so a service that is off is
      // excluded before the query rather than filtered afterwards.
      const paused = yield* identities.pauseInactive(
        at - autoPauseAfterMs,
        at,
        enabled,
      );
      const flaggable = refreshlessServices.filter((service) =>
        enabled.includes(service),
      );
      const flagged =
        flaggable.length === 0 ? 0 : yield* flagExpiring(flaggable, at);
      const usernamesReleased = yield* profiles.releaseExpired;

      // Expired rows can never authenticate again, so the sweep is pure
      // hygiene: without it, abandoned sign-ins and callback states accumulate
      // forever.
      const sessionsRemoved = yield* sessions.removeExpired(at);
      const oauthStatesRemoved = yield* oauthStates.removeExpired(at);

      const cutoff = at - finishedJobRetentionMs;
      // The DELETE returns exactly the ids it removed, so the sweep clears the
      // hubs of those jobs and not a hub whose row was inserted since.
      const finished = yield* jobs.removeFinishedBefore(cutoff);
      const hubsRemoved = yield* removeHubs(finished);

      return {
        paused,
        flagged,
        usernamesReleased,
        jobsRemoved: finished.length,
        hubsRemoved,
        sessionsRemoved,
        oauthStatesRemoved,
      } satisfies DailyReport;
    });

    return { run } satisfies DailyMaintenanceShape;
  });

export class DailyMaintenance extends Context.Service<
  DailyMaintenance,
  DailyMaintenanceShape
>()("spotistats/sync/DailyMaintenance") {
  static readonly make = make;

  static readonly layer = (
    options: DailyMaintenanceOptions,
  ): Layer.Layer<
    DailyMaintenance,
    never,
    | Identities
    | Jobs
    | JobHubs
    | ProfileService
    | OAuthStates
    | Sessions
  > =>
    Layer.effect(this, this.make(options)).pipe(
      Layer.provide(
        MusicServices.layer(options.services).pipe(
          Layer.provide(Flags.layer(options.source, "sync")),
        ),
      ),
    );
}
