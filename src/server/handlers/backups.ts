import { Effect, Layer, Option } from "effect";
import { HttpApiBuilder, HttpApiError } from "effect/http-api";

import { Api, type Capabilities, type ServiceId } from "~/api";
import { BackupInvalid, type BackupInclude } from "~/api/backups";
import type { JobJson } from "~/api/jobs";
import { UpstreamError } from "~/api/errors";
import {
  ServiceNotSupported,
  ServiceScopeMissing,
} from "~/api/transfers";

import { withAccount } from "../api";
import { Identities } from "../db/identities";
import { CloudflareEnvLive, type Env } from "../env";
import { Flags, serviceFlagKey } from "../flags";
import { toRecord } from "../jobs/api";
import { Jobs } from "../jobs/jobs";
import { originAllowed } from "../middleware-core";
import { musicServices } from "../services";
import type { ServiceError } from "../services/errors";
import { MusicServices } from "../services/registry";
import { IdentityTokens } from "../services/tokens";

/**
 * Starting a library backup (T21, ARCHITECTURE §7.3).
 *
 * The checks happen before a job exists, so the Library page gets one typed
 * reason (a dark service, a category it cannot read) instead of a job that
 * fails after a minute of reading. History alone is always allowed: it comes
 * from the account's UserStore, not from the service.
 */

const notFound = () => new HttpApiError.NotFound({});

const missingScopes = (
  granted: string,
  required: readonly string[],
): readonly string[] => {
  const have = new Set(granted.split(" ").filter((scope) => scope !== ""));

  return required.filter((scope) => !have.has(scope));
};

/**
 * The request-scoped layers a backup route needs. Flagship is evaluated for
 * the signed-in account, so a service rolled out to one person works for them
 * and not for everybody.
 */
const requestLive = (env: Env, targetingKey: string) => {
  const flags = Flags.layer(env, targetingKey);
  const music = MusicServices.layer(musicServices(env)).pipe(
    Layer.provide(flags),
  );
  const tokens = IdentityTokens.layer().pipe(
    Layer.provide(music),
    Layer.provide(CloudflareEnvLive(env)),
  );

  return Layer.mergeAll(flags, music, tokens);
};

export type BackupValidationFailure =
  | { readonly kind: "invalid"; readonly message: string }
  | { readonly kind: "unsupported"; readonly capability: string };

/**
 * Checks a selection against the service's capabilities (T21 step 1).
 *
 * Pure, so the Library page's disabled checkboxes and the server's rejection
 * read the same rules; a null capability set means the service has no
 * `libraryRead` at all. History is always allowed because it comes from the
 * account's UserStore rather than from the service.
 */
export const validateBackup = (
  include: BackupInclude,
  capabilities: Capabilities | null,
): BackupValidationFailure | null => {
  if (
    !include.playlists &&
    !include.likedTracks &&
    !include.savedAlbums &&
    !include.followedArtists &&
    !include.history
  ) {
    return { kind: "invalid", message: "Choose at least one thing to back up." };
  }

  if (capabilities === null) {
    return { kind: "unsupported", capability: "library" };
  }

  const categories = [
    {
      selected: include.playlists,
      name: "playlists",
      access: capabilities.library.playlists,
    },
    {
      selected: include.likedTracks,
      name: "liked tracks",
      access: capabilities.library.likedTracks,
    },
    {
      selected: include.savedAlbums,
      name: "saved albums",
      access: capabilities.library.savedAlbums,
    },
    {
      selected: include.followedArtists,
      name: "followed artists",
      access: capabilities.library.followedArtists,
    },
  ];

  for (const category of categories) {
    if (category.selected && category.access === "none") {
      return { kind: "unsupported", capability: category.name };
    }
  }

  return null;
};

type BackupHttpError =
  | HttpApiError.NotFound
  | HttpApiError.Unauthorized
  | BackupInvalid
  | ServiceNotSupported
  | ServiceScopeMissing
  | UpstreamError;

/**
 * The service a failure names. The limiter's rate and quota errors carry no
 * service because one limiter instance serves one service; those cases keep
 * the service the route was for.
 */
const serviceOf = (error: ServiceError, fallback: ServiceId): ServiceId =>
  "service" in error && typeof error.service === "string"
    ? (error.service as ServiceId)
    : fallback;

/** Maps the service abstraction's failures onto the API's declared ones. */
const toApiError =
  (fallback: ServiceId) =>
  (error: ServiceError): BackupHttpError => {
    switch (error._tag) {
      case "ServiceDisabled":
        return notFound();
      case "ServiceNotSupported":
        return new ServiceNotSupported({
          service: serviceOf(error, fallback),
          capability: error.capability,
        });
      case "ServiceScopeMissing":
        return new ServiceScopeMissing({
          service: serviceOf(error, fallback),
          scopes: [...error.scopes],
        });
      case "ServiceUnauthorized":
        return new HttpApiError.Unauthorized({});
      case "ServiceRateLimited":
        return new UpstreamError({
          service: "upstream",
          message: "The service asked us to slow down.",
          status: 429,
          retryAfterMs: error.retryAfterMs,
        });
      case "ServiceQuotaExhausted":
        return new UpstreamError({
          service: "upstream",
          message: "The service's daily quota is exhausted.",
          status: 429,
        });
      case "ServiceUpstreamError":
        return new UpstreamError({
          service: serviceOf(error, fallback),
          message: error.message,
          status: error.status,
        });
      case "UpstreamLimiterUnavailable":
        return new UpstreamError({
          service: error.service,
          message: error.message,
          status: null,
        });
    }
  };

export const BackupGroupLive = (env: Env) => {
  const isDevelopment = env.FLAGS_OVERRIDE !== undefined;

  return HttpApiBuilder.group(Api, "backups", (handlers) =>
    handlers.handle("create", ({ request, payload }) =>
      Effect.gen(function* () {
        if (
          !originAllowed(
            request.headers.origin ?? null,
            env.PUBLIC_ORIGIN,
            isDevelopment,
          )
        ) {
          return yield* new HttpApiError.Forbidden({});
        }

        return yield* withAccount(request, ({ account }) =>
          Effect.gen(function* () {
            const service = payload.service;
            const include = payload.include;
            const flags = yield* Flags;

            // A service whose flag is off is indistinguishable from one this
            // build does not ship (ARCHITECTURE §9).
            if (!(yield* flags.isEnabled(serviceFlagKey(service)))) {
              return yield* notFound();
            }

            const identities = yield* Identities;
            const identity =
              (yield* identities.listByAccount(account.id)).find(
                (candidate) =>
                  candidate.service === service &&
                  candidate.status !== "revoked",
              ) ?? null;

            if (identity === null) return yield* notFound();

            const music = yield* MusicServices;
            const musicService = yield* Effect.mapError(
              music.get(service),
              toApiError(service),
            );

            // A history-only backup never calls the library, so it stays
            // available even if the reader is missing. A ticked library
            // category needs both the reader and the capability.
            const wantsLibrary =
              include.playlists ||
              include.likedTracks ||
              include.savedAlbums ||
              include.followedArtists;
            const selection = validateBackup(
              include,
              wantsLibrary && Option.isNone(musicService.libraryRead)
                ? null
                : musicService.capabilities,
            );

            if (selection !== null) {
              return yield* selection.kind === "invalid"
                ? new BackupInvalid({ message: selection.message })
                : new ServiceNotSupported({
                    service,
                    capability: selection.capability,
                  });
            }

            // Last.fm's auth has no OAuth scope list; its session key is the
            // whole credential, so an empty stored scope is not a refusal.
            const requiredRead =
              service === "lastfm" ||
              musicService.auth.scopes.read.length === 0
                ? []
                : musicService.auth.scopes.read;
            const missing = missingScopes(identity.scopes, requiredRead);

            if (missing.length > 0) {
              return yield* new ServiceScopeMissing({
                service,
                scopes: [...missing],
              });
            }

            // The workflow unseals the token again; this read makes a revoked
            // credential fail here, before a job the person is waiting on.
            const tokens = yield* IdentityTokens;

            yield* Effect.mapError(tokens.get(identity), toApiError(service));

            const jobs = yield* Jobs;
            // The endpoint schema decoded this payload and it is JSON-shaped.
            // oxlint-disable-next-line quality/no-chained-type-assertions -- the endpoint schema validated this payload and it is JSON-shaped
            const params = payload as unknown as JobJson;

            return toRecord(
              yield* jobs.create({
                accountId: account.id,
                kind: "backup",
                params,
              }),
            );
          }).pipe(Effect.provide(requestLive(env, account.id))),
        );
      }),
    ),
  );
};
