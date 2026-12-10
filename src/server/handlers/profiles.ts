import { Effect, Option } from "effect";
import type { HttpServerRequest } from "effect/http/HttpServerRequest";
import { HttpApiBuilder, HttpApiError } from "effect/http-api";

import {
  Api,
  RateLimited,
  UsernameCooldown,
  UsernameInvalid,
  UsernameTaken,
  UpstreamError,
} from "~/api";
import { isTerminal } from "~/lib/jobs";
import { normaliseContactEmail } from "~/lib/settings";

import { expireSessionCookie } from "../api";
import { Accounts } from "../db/accounts";
import { Identities } from "../db/identities";
import { Sessions } from "../db/sessions";
import { Flags, type FlagsSource } from "../flags";
import { Jobs } from "../jobs/jobs";
import { ProfileService, type ProfileUpdate } from "../profiles";
import { UserStores } from "../userStore/client";
import {
  createRateLimiter,
  usernameLookupRateLimit,
  type RateLimiter,
} from "../rateLimit";

/**
 * `/api/profile` and `/api/usernames/:name/available` (ARCHITECTURE §11, §12).
 *
 * The signed-in account arrives through `resolveAccount`, the same hook the
 * stats group takes, so this module has no second way to authenticate. Flags
 * are evaluated for that account, which is how `feature-public-profiles` can
 * be turned on for one person before everyone.
 */

export type ProfileAccountResolver<R = never> = (
  request: HttpServerRequest,
) => Effect.Effect<string, HttpApiError.Unauthorized | UpstreamError, R>;

/**
 * The lookup limiter is per isolate: one instance per module, shared by every
 * request that isolate handles. A test passes its own so a 429 is reachable
 * without 20 real requests.
 */
export const usernameLookupLimiter = createRateLimiter(usernameLookupRateLimit);

/**
 * The address to count. Cloudflare sets `cf-connecting-ip` and strips any
 * inbound copy, so it is the one header worth trusting; the socket address is
 * the fallback for a local run, where every request shares one key.
 */
const clientKey = (request: HttpServerRequest): string =>
  request.headers["cf-connecting-ip"] ??
  Option.getOrElse(request.remoteAddress, () => "local");

/** The flag check, scoped to this handler call's account. */
const publicProfilesEnabled = (
  source: FlagsSource,
  accountId: string,
): Effect.Effect<boolean> =>
  Effect.gen(function* () {
    const flags = yield* Flags;

    return yield* flags.isEnabled("feature-public-profiles");
  }).pipe(Effect.provide(Flags.layer(source, accountId)));

export const ProfileGroupLive = <R = never>(
  source: FlagsSource,
  resolveAccount: ProfileAccountResolver<R>,
  limiter: RateLimiter = usernameLookupLimiter,
) =>
  HttpApiBuilder.group(Api, "profile", (handlers) =>
    handlers
      .handle("profile", ({ request }) =>
        Effect.gen(function* () {
          const accountId = yield* resolveAccount(request);
          const service = yield* ProfileService;

          return yield* service.get(accountId);
        }),
      )
      .handle("updateProfile", ({ request, payload }) =>
        Effect.gen(function* () {
          const accountId = yield* resolveAccount(request);
          const service = yield* ProfileService;
          const displayName = payload.displayName?.trim();

          // A name of spaces passes the length check but is not a name.
          if (payload.displayName !== undefined && displayName === "") {
            return yield* new HttpApiError.BadRequest({});
          }

          let contactEmail: string | null | undefined;
          let contactEmailVerified: boolean | undefined;

          if (payload.contactEmail !== undefined) {
            const normalised = normaliseContactEmail(payload.contactEmail);

            if (!normalised.ok) {
              return yield* new HttpApiError.BadRequest({});
            }

            contactEmail = normalised.email;
            contactEmailVerified = false;

            if (contactEmail !== null) {
              const identities = yield* Identities;
              const rows = yield* identities.listByAccount(accountId);
              const wanted = contactEmail.toLowerCase();

              contactEmailVerified = rows.some(
                (identity) =>
                  identity.email !== null &&
                  identity.email.trim().toLowerCase() === wanted &&
                  identity.emailVerified,
              );
            }
          }

          const update: ProfileUpdate = {
            ...payload,
            ...(displayName !== undefined && { displayName }),
            ...(contactEmail !== undefined && {
              contactEmail,
              contactEmailVerified,
            }),
          };

          return yield* service.update(accountId, update);
        }),
      )
      .handle("claimUsername", ({ request, payload }) =>
        Effect.gen(function* () {
          const accountId = yield* resolveAccount(request);

          // A disabled feature is hidden, not explained: the client that has
          // the route cached sees the same 404 a disabled service's auth
          // route gives (ARCHITECTURE §9).
          if (!(yield* publicProfilesEnabled(source, accountId))) {
            return yield* new HttpApiError.NotFound({});
          }

          const service = yield* ProfileService;
          const claimed = yield* service.claimUsername(
            accountId,
            payload.username,
          );

          switch (claimed._tag) {
            case "invalid":
              return yield* new UsernameInvalid({ reason: claimed.reason });
            case "taken":
              return yield* new UsernameTaken({});
            case "cooldown":
              return yield* new UsernameCooldown({ retryAt: claimed.retryAt });
            case "claimed":
              return claimed.profile;
          }
        }),
      )
      .handle("unsetUsername", ({ request }) =>
        Effect.gen(function* () {
          const accountId = yield* resolveAccount(request);

          // The username routes disappear together when the feature is off.
          if (!(yield* publicProfilesEnabled(source, accountId))) {
            return yield* new HttpApiError.NotFound({});
          }

          const service = yield* ProfileService;

          return yield* service.unsetUsername(accountId);
        }),
      )
      .handle("publicProfile", ({ params }) =>
        Effect.gen(function* () {
          const service = yield* ProfileService;
          const resolution = yield* service.resolvePublic(params.username);

          if (resolution._tag !== "profile") {
            return yield* new HttpApiError.NotFound({});
          }

          return resolution.view;
        }),
      )
      .handle("usernameAvailable", ({ request, params }) =>
        Effect.gen(function* () {
          const accountId = yield* resolveAccount(request);

          if (!(yield* publicProfilesEnabled(source, accountId))) {
            return yield* new HttpApiError.NotFound({});
          }

          const decision = limiter.check(clientKey(request));

          if (!decision.allowed) {
            return yield* new RateLimited({
              retryAfterMs: decision.retryAfterMs,
            });
          }

          const service = yield* ProfileService;

          return yield* service.availability(params.name);
        }),
      )
      .handle("deleteAccount", ({ request, query }) =>
        Effect.gen(function* () {
          const accountId = yield* resolveAccount(request);
          const service = yield* ProfileService;
          const profile = yield* service.get(accountId);
          const typed = query.confirm.trim().toLowerCase();

          // The typed confirmation is the last guard against a stray request.
          // The screen accepts the account's username or the word "delete",
          // whether or not a username exists.
          if (
            typed !== "delete" &&
            (profile.username === null ||
              typed !== profile.username.toLowerCase())
          ) {
            return yield* new HttpApiError.BadRequest({});
          }

          const jobs = yield* Jobs;
          const active = (yield* jobs.list(accountId, 100)).filter(
            (job) => !isTerminal(job.status),
          );

          // Stop the work before anything it depends on disappears: a running
          // transfer would otherwise keep writing into a store or a connection
          // that deletion just removed.
          for (const job of active) yield* jobs.cancel(job);

          const sessions = yield* Sessions;

          yield* sessions.removeByAccount(accountId);

          // Connection rows are the only place provider credentials live, so
          // they go now rather than waiting for a sweep.
          const identities = yield* Identities;
          const rows = yield* identities.listByAccount(accountId);

          for (const row of rows) yield* identities.remove(row.id);

          // Last, because it tombstones the store: once this returns, an
          // in-flight ingest is refused rather than recreating history.
          const stores = yield* UserStores;

          yield* Effect.tryPromise({
            try: () => stores.forAccount(accountId).deleteAll(),
            catch: (cause) => {
              console.error(
                `Failed to delete the account's history for ${accountId}`,
                cause,
              );

              return new UpstreamError({
                service: "database",
                message: "Failed to delete the account's history",
                status: null,
              });
            },
          });

          // Free the name as a 30-day hold, so links to the old profile cannot
          // be inherited by whoever claims it next (ARCHITECTURE §11).
          yield* service.releaseName(accountId);

          const accounts = yield* Accounts;

          yield* accounts.softDelete(accountId, Date.now());
          yield* expireSessionCookie;

          return { deleted: true as const };
        }),
      )
      /**
       * Clears the history but keeps the account, its sessions, its
       * connections and their tokens. Cancelling the active jobs first stops
       * one of them from writing the plays straight back in.
       */
      .handle("clearHistory", ({ request }) =>
        Effect.gen(function* () {
          const accountId = yield* resolveAccount(request);

          const jobs = yield* Jobs;
          const active = (yield* jobs.list(accountId, 100)).filter(
            (job) => !isTerminal(job.status),
          );

          for (const job of active) yield* jobs.cancel(job);

          const stores = yield* UserStores;

          yield* Effect.tryPromise({
            try: () => stores.forAccount(accountId).clearHistory(),
            catch: (cause) => {
              console.error(
                `Failed to clear the account's history for ${accountId}`,
                cause,
              );

              return new UpstreamError({
                service: "database",
                message: "Failed to clear the account's history",
                status: null,
              });
            },
          });

          // The public card now has nothing to show; drop the cached hash so
          // the next render recomputes it instead of serving the old summary.
          const service = yield* ProfileService;

          yield* service.clearSummaryVersion(accountId);

          return { cleared: true as const };
        }),
      ),
  );
