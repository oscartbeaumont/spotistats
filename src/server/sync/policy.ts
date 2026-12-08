import type { ServiceId } from "~/api";
import type { UpstreamError } from "~/api/errors";
import { isClientCredentialFailure } from "~/lib/authorization";

import { capabilitiesOf } from "../services/capabilities";
import type { ServiceError } from "../services/errors";
import { isServiceId } from "../services/model";

/**
 * When the sync engine runs, and what it does after a failure (T13).
 *
 * The decisions live here, away from the queue and the database, so the
 * scheduler, the consumer and the nightly sweep cannot disagree about a
 * service's cadence or about which failure is worth another attempt. They are
 * pure on purpose: the intervals and error mapping are the part of the engine
 * most likely to change, and the part a reviewer should be able to read in one
 * screen.
 */

const minute = 60_000;
const hour = 60 * minute;
const day = 24 * hour;

/**
 * How often a service's incremental history is polled. Spotify, Apple Music
 * and Last.fm each expose a recent window; 15 minutes keeps a day of listening
 * within the window and matches the existing Spotify sync (ARCHITECTURE §2).
 */
export const syncIntervalsMs = {
  spotify: 15 * minute,
  "apple-music": 15 * minute,
  lastfm: 15 * minute,
} as const satisfies Partial<Record<ServiceId, number>>;

/** A service with a history source but no interval of its own still syncs. */
export const defaultSyncIntervalMs = 15 * minute;

export const syncIntervalMs = (service: string): number =>
  Object.hasOwn(syncIntervalsMs, service)
    ? syncIntervalsMs[service as keyof typeof syncIntervalsMs]
    : defaultSyncIntervalMs;

/**
 * Six months without a visit pauses a connection (ARCHITECTURE §3). The sweep
 * measures the account, not the identity: a dormant person should not keep
 * costing upstream quota with four connected services.
 */
export const autoPauseAfterMs = 183 * day;

/**
 * A manual "Refresh" is allowed once a minute per connection; the same window
 * the app uses for a manual sync today.
 */
export const manualRefreshIntervalMs = minute;

/** Finished jobs are kept for 90 days, then their D1 row and hub are removed. */
export const finishedJobRetentionMs = 90 * day;

/**
 * The nightly sweep warns this far ahead of a credential expiring. Apple Music
 * User Tokens are the one credential the server cannot refresh, so its holder
 * gets a week's notice to sign in again.
 */
export const reauthWarningLeadMs = 7 * day;

/**
 * Services whose stored credential cannot be refreshed server-side. Spotify
 * refreshes hourly and Last.fm sessions do not expire, so only Apple's Music
 * User Token needs the nightly warning; flagging the others would ask for a
 * reconnect every night.
 */
export const refreshlessServices: readonly ServiceId[] = ["apple-music"];

/**
 * Whether a service can report listening history at all. YouTube Music and
 * SoundCloud have no history source (ARCHITECTURE §6.3), so their identities
 * must not be queued every quarter hour just to be told so.
 */
export const isSyncableService = (service: string): service is ServiceId =>
  isServiceId(service) && capabilitiesOf(service).history.api !== "none";

/**
 * A status that will not succeed on retry. 400 is deliberately absent: a
 * rejected *request* is not a rejected *authorization*, and asking the user to
 * reconnect over one would demand a reclaim that cannot fix it. This is the
 * classification the existing Spotify sync's tests pinned (T13 keeps it).
 */
export const isPermanentStatus = (status: number | null): boolean =>
  status === 401 || status === 403;

/** What the engine should do after one failed sync attempt. */
export type SyncFailureAction =
  /** Nothing can be done for this connection right now; leave it untouched. */
  | { readonly kind: "skip"; readonly reason: "disabled" }
  /**
   * Keep the connection active and try again later. `lastError` is what
   * Settings shows until the next success clears it.
   */
  | {
      readonly kind: "retry";
      readonly lastError: string;
      readonly nextSyncAfter: number;
    }
  /** The credential is dead; only signing in again can fix it. */
  | { readonly kind: "reauth"; readonly lastError: string };

export interface SyncFailureInput {
  readonly service: string;
  readonly error: ServiceError | UpstreamError;
  /** When this attempt failed. */
  readonly now: number;
  /** The service's normal interval, used for a plain transient failure. */
  readonly intervalMs: number;
}

/** Records a failure message the way the existing sync does: `service: cause`. */
const describe = (service: string, error: ServiceError | UpstreamError): string =>
  error._tag === "UpstreamError"
    ? error.message
    : `${service}: ${error.message}`;

const retryAt = (now: number, afterMs: number): number => now + Math.max(afterMs, minute);

/**
 * Maps one failure to its retry schedule or its re-auth requirement.
 *
 * A rate limit keeps the limiter's own retry hint, a quota waits for the
 * reset, and a plain transient failure waits a full interval so a broken
 * upstream is not hammered by the quarter-hour cron.
 */
export const classifySyncFailure = ({
  service,
  error,
  now,
  intervalMs,
}: SyncFailureInput): SyncFailureAction => {
  switch (error._tag) {
    case "ServiceDisabled":
      return { kind: "skip", reason: "disabled" };

    case "ServiceUnauthorized":
      return { kind: "reauth", lastError: describe(service, error) };

    case "ServiceScopeMissing":
      return {
        kind: "reauth",
        lastError: `${service}: reconnect to grant ${error.scopes.join(", ")}`,
      };

    case "ServiceRateLimited":
      return {
        kind: "retry",
        lastError: `${service}: rate limited; retrying in ${Math.ceil(error.retryAfterMs / 1000)}s`,
        nextSyncAfter: retryAt(now, error.retryAfterMs),
      };

    case "ServiceQuotaExhausted":
      return {
        kind: "retry",
        lastError: `${service}: daily quota exhausted until ${new Date(error.resetsAtMs).toISOString()}`,
        nextSyncAfter: retryAt(now, error.resetsAtMs - now),
      };

    case "ServiceNotSupported":
      // This build cannot sync the service; retry rarely so the connection
      // starts working when the implementation lands, but never spin on it.
      return {
        kind: "retry",
        lastError: describe(service, error),
        nextSyncAfter: retryAt(now, day),
      };

    case "UpstreamLimiterUnavailable":
      return {
        kind: "retry",
        lastError: describe(service, error),
        nextSyncAfter: retryAt(now, 5 * minute),
      };

    case "ServiceUpstreamError":
      // `invalid_client` is the app's own secret being rejected, not the
      // user's authorization: retrying costs nothing and a reconnect cannot
      // fix it, so it must not flip every connection to `reauth_required`.
      return isPermanentStatus(error.status) &&
        !isClientCredentialFailure(error.message)
        ? { kind: "reauth", lastError: describe(service, error) }
        : {
            kind: "retry",
            lastError: describe(service, error),
            nextSyncAfter: retryAt(
              now,
              error.status === 429 ? minute : intervalMs,
            ),
          };

    case "UpstreamError":
      // D1 or a Durable Object failed. The sync itself may be fine, so this is
      // always transient; a persistent fault shows up in the message.
      return {
        kind: "retry",
        lastError: describe(service, error),
        nextSyncAfter: retryAt(now, intervalMs),
      };
  }
};
