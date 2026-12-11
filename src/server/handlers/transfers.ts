import { Effect, Layer, Option, Schema, Stream } from "effect";
import { HttpApiBuilder, HttpApiError } from "effect/http-api";

import { Api, type ServiceId } from "~/api";
import { UpstreamError } from "~/api/errors";
import type { JobItem, JobItemInput, JobJson } from "~/api/jobs";
import {
  ServiceNotSupported as ApiServiceNotSupported,
  ServiceScopeMissing as ApiServiceScopeMissing,
  TransferInvalid,
  TransferParams,
  TransferResult,
  type CatalogSearch,
  type ReviewSubmission,
  type TransferRetryPlan,
} from "~/api/transfers";
import type { Capabilities } from "~/api";
import { isTerminal } from "~/lib/jobs";
import { isServiceId } from "~/server/services/model";

import { withAccount } from "../api";
import { Identities } from "../db/identities";
import { CloudflareEnvLive, type Env } from "../env";
import { Flags } from "../flags";
import { toRecord } from "../jobs/api";
import { JobHubs, type JobHubStub } from "../jobs/hub";
import { Jobs } from "../jobs/jobs";
import { originAllowed } from "../middleware-core";
import { musicServices } from "../services";
import type { ServiceError } from "../services/errors";
import type { LibraryReader, ServiceConnection } from "../services/MusicService";
import {
  AlbumRef,
  ArtistRef,
  TrackRef,
} from "../services/model";
import { MusicServices } from "../services/registry";
import { IdentityTokens } from "../services/tokens";

/**
 * The transfer API (T20, ARCHITECTURE §7.2, §12).
 *
 * Creation validates the flags, both connections' capabilities and the write
 * scopes before a job exists, so the wizard gets one typed reason (a missing
 * scope, an unsupported category) rather than a job that fails halfway
 * through a write. Review validates that every uncertain row has a decision,
 * then releases the waiting workflow.
 */

const notFound = () => new HttpApiError.NotFound({});
const invalid = (message: string) => new TransferInvalid({ message });

/** An internal wrapper so the RPC's cause stays typed until it is logged. */
class TransferRpcFailed extends Schema.TaggedError<
  TransferRpcFailed,
  { readonly brand: unique symbol }
>()("TransferRpcFailed", {
  message: Schema.String,
  cause: Schema.String,
}) {}

/**
 * Runs one RPC and turns a rejection into the declared 502.
 *
 * The cause goes to the Worker log; the response carries only the action.
 * A job hub or R2 rejection can name internal ids or keys, and the wizard
 * only needs to know which step failed.
 */
const attempt = <A>(
  service: string,
  action: string,
  run: () => PromiseLike<A>,
): Effect.Effect<A, UpstreamError> =>
  Effect.tryPromise({
    try: async () => run(),
    catch: (cause) =>
      new TransferRpcFailed({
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
          service,
          message: error.message,
          status: null,
        }),
    ),
  );

/** One category's read/write answer from `Capabilities.library`. */
type Access = Capabilities["library"]["playlists"];

const canRead = (access: Access): boolean =>
  access === "read" || access === "readwrite";

const canWrite = (access: Access): boolean => access === "readwrite";

export type TransferValidationFailure =
  | {
      readonly kind: "unsupported";
      readonly service: ServiceId;
      readonly capability: string;
    }
  | { readonly kind: "invalid"; readonly message: string };

export interface TransferLookups {
  /** The target catalog can find an album by UPC or search. */
  readonly album: boolean;
  /** The target catalog can find an artist by name. */
  readonly artist: boolean;
}

/**
 * Checks a selection against both services' capabilities (T20 step 1).
 *
 * Pure, so the wizard's disabled checkboxes and the server's rejection read
 * the same rules. A null source is an archive: it holds only what T21 wrote,
 * so it has no capabilities to check.
 */
export const validateTransfer = (
  params: TransferParams,
  source: Capabilities | null,
  target: Capabilities,
  lookups: TransferLookups,
): TransferValidationFailure | null => {
  if (params.source.type === "service" && params.source.service === params.target) {
    return {
      kind: "invalid",
      message: "Choose a different service to transfer into.",
    };
  }

  const categories: {
    readonly selected: boolean;
    readonly name: string;
    readonly read: Access;
    readonly write: Access;
    readonly lookup: boolean;
  }[] = [
    {
      selected:
        params.items.playlists === "all" || params.items.playlists.length > 0,
      name: "playlists",
      read: source?.library.playlists ?? "readwrite",
      write: target.library.playlists,
      lookup: true,
    },
    {
      selected: params.items.likedTracks,
      name: "liked tracks",
      read: source?.library.likedTracks ?? "readwrite",
      write: target.library.likedTracks,
      lookup: true,
    },
    {
      selected: params.items.savedAlbums,
      name: "saved albums",
      read: source?.library.savedAlbums ?? "readwrite",
      write: target.library.savedAlbums,
      lookup: lookups.album,
    },
    {
      selected: params.items.followedArtists,
      name: "followed artists",
      read: source?.library.followedArtists ?? "readwrite",
      write: target.library.followedArtists,
      lookup: lookups.artist,
    },
  ];

  if (!categories.some((category) => category.selected)) {
    return {
      kind: "invalid",
      message: "Choose at least one thing to transfer.",
    };
  }

  for (const category of categories) {
    if (!category.selected) continue;

    if (params.source.type === "service" && !canRead(category.read)) {
      return {
        kind: "unsupported",
        service: params.source.service,
        capability: category.name,
      };
    }

    if (!canWrite(category.write)) {
      return {
        kind: "unsupported",
        service: params.target,
        capability: category.name,
      };
    }

    if (!category.lookup) {
      return {
        kind: "unsupported",
        service: params.target,
        capability: category.name,
      };
    }
  }

  return null;
};

const missingScopes = (
  granted: string,
  required: readonly string[],
): readonly string[] => {
  const have = new Set(granted.split(" ").filter((scope) => scope !== ""));

  return required.filter((scope) => !have.has(scope));
};

/**
 * The request-scoped layers a transfer route needs.
 *
 * Flagship is evaluated for the signed-in account, so a service rolled out to
 * one person works for them and not for everybody. The registry is rebuilt
 * per request for the same reason.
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

/** The API errors a service failure can become. */
type TransferHttpError =
  | HttpApiError.NotFound
  | HttpApiError.Unauthorized
  | ApiServiceNotSupported
  | ApiServiceScopeMissing
  | UpstreamError;

/**
 * The service a failure names. The limiter's rate and quota errors carry no
 * service because one limiter instance serves one service; those cases keep
 * the service the call was for instead of guessing Spotify.
 */
const serviceOf = (error: ServiceError, fallback: ServiceId): ServiceId =>
  "service" in error && isServiceId(error.service) ? error.service : fallback;

/** Maps the service abstraction's failures onto the API's declared ones. */
const toApiError =
  (fallback: ServiceId) =>
  (error: ServiceError): TransferHttpError => {
    switch (error._tag) {
      case "ServiceDisabled":
        return notFound();
      case "ServiceNotSupported":
        return new ApiServiceNotSupported({
          service: serviceOf(error, fallback),
          capability: error.capability,
        });
      case "ServiceScopeMissing":
        return new ApiServiceScopeMissing({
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

const serviceOr = <A, R>(
  effect: Effect.Effect<A, ServiceError, R>,
  fallback: ServiceId,
): Effect.Effect<A, TransferHttpError, R> =>
  effect.pipe(Effect.mapError(toApiError(fallback)));

const connectionFrom = (
  identity: {
    readonly id: string;
    readonly externalUserId: string;
    readonly scopes: string;
  },
  accessToken: string,
): ServiceConnection => ({
  identityId: identity.id,
  externalUserId: identity.externalUserId,
  accessToken,
  scopes: identity.scopes.split(" ").filter((scope) => scope !== ""),
});

const decodeParams = (json: string): TransferParams | null => {
  try {
    return Option.getOrNull(
      Schema.decodeUnknownOption(TransferParams)(JSON.parse(json)),
    );
  } catch {
    return null;
  }
};

/** Counts a stream only when the service claims that category at all. */
const countIf = (
  supported: boolean,
  stream: Stream.Stream<unknown, ServiceError>,
) => (supported ? Stream.runCount(stream) : Effect.succeed(0));

/**
 * A category's count: the service's cheap total where it has one, otherwise
 * everything the stream yields. An unsupported category is always zero.
 */
const countCategory = (
  supported: boolean,
  counted: number | null,
  stream: () => Stream.Stream<unknown, ServiceError>,
): Effect.Effect<number, ServiceError> =>
  !supported
    ? Effect.succeed(0)
    : counted === null
      ? countIf(true, stream())
      : Effect.succeed(counted);

const decodeTrack = (value: unknown): TrackRef | null =>
  Option.getOrNull(Schema.decodeUnknownOption(TrackRef)(value));

const decodeAlbum = (value: unknown): AlbumRef | null =>
  Option.getOrNull(Schema.decodeUnknownOption(AlbumRef)(value));

const decodeArtist = (value: unknown): ArtistRef | null =>
  Option.getOrNull(Schema.decodeUnknownOption(ArtistRef)(value));

/** The source item key a row was written under, for grouping a retry. */
const sourceItemKey = (value: unknown): string | null => {
  if (typeof value !== "object" || value === null) return null;

  const key = (value as { readonly itemKey?: unknown }).itemKey;

  return typeof key === "string" ? key : null;
};

const decodeResult = (json: string | null): TransferResult | null => {
  if (json === null) return null;

  try {
    return Option.getOrNull(
      Schema.decodeUnknownOption(TransferResult)(JSON.parse(json)),
    );
  } catch {
    return null;
  }
};

/** Reads every page of a review/missing list from the JobHub. */
const reviewItems = async (
  hub: JobHubStub,
  status: "review" | "missing",
): Promise<readonly unknown[]> => {
  const rows: unknown[] = [];
  let cursor: number | null = null;

  do {
    const page = await hub.items({ status, cursor, limit: 500 });

    rows.push(...page.items);
    cursor = page.nextCursor;
  } while (cursor !== null);

  return rows;
};

interface RowLike {
  readonly id: number;
  readonly itemKey: string;
  readonly status: string;
  readonly source: unknown;
  readonly chosen: unknown;
  readonly candidates: readonly unknown[];
}

const asRow = (value: unknown): RowLike | null => {
  if (typeof value !== "object" || value === null) return null;

  const row = value as Partial<RowLike>;

  if (
    typeof row.id !== "number" ||
    typeof row.itemKey !== "string" ||
    typeof row.status !== "string" ||
    row.source === undefined ||
    row.source === null ||
    !Array.isArray(row.candidates)
  ) {
    return null;
  }

  return row as RowLike;
};

export const TransferGroupLive = (env: Env) => {
  const isDevelopment = env.FLAGS_OVERRIDE !== undefined;

  return HttpApiBuilder.group(Api, "transfers", (handlers) =>
    handlers
      .handle("create", ({ request, payload }) =>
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
              const flags = yield* Flags;

              // A dark feature is indistinguishable from one this build does
              // not ship (ARCHITECTURE §9).
              if (!(yield* flags.isEnabled("feature-transfers"))) {
                return yield* notFound();
              }

              if (
                payload.source.type === "service" &&
                payload.retryOf === undefined
              ) {
                if (!(yield* flags.isServiceEnabled(payload.source.service))) {
                  return yield* notFound();
                }
              }

              if (!(yield* flags.isServiceEnabled(payload.target))) {
                return yield* notFound();
              }

              const identities = yield* Identities;
              const rows = yield* identities.listByAccount(account.id);
              const find = (service: string) =>
                rows.find(
                  (identity) =>
                    identity.service === service &&
                    identity.status !== "revoked",
                ) ?? null;

              const targetIdentity = find(payload.target);

              if (targetIdentity === null) return yield* notFound();

              const music = yield* MusicServices;
              const targetService = yield* serviceOr(
                music.get(payload.target),
                payload.target,
              );
              const catalog = Option.getOrNull(targetService.catalog);
              const targetCapabilities = targetService.capabilities;
              const sourceCapabilities =
                payload.source.type === "service" &&
                payload.retryOf === undefined
                  ? (yield* serviceOr(
                      music.get(payload.source.service),
                      payload.source.service,
                    )).capabilities
                  : null;

              const validation = validateTransfer(
                payload,
                sourceCapabilities,
                targetCapabilities,
                {
                  album:
                    catalog !== null &&
                    (catalog.albumByUpc !== undefined ||
                      catalog.albumSearch !== undefined),
                  artist: catalog !== null && catalog.artistSearch !== undefined,
                },
              );

              if (validation !== null) {
                return yield* validation.kind === "invalid"
                  ? invalid(validation.message)
                  : new ApiServiceNotSupported({
                      service: validation.service,
                      capability: validation.capability,
                    });
              }

              // Last.fm's auth has no OAuth scope list; its session key is the
              // whole credential, so an empty stored scope is not a refusal.
              const requiredWrite =
                payload.target === "lastfm"
                  ? []
                  : targetService.auth.scopes.write;
              const missingWrite = missingScopes(
                targetIdentity.scopes,
                requiredWrite,
              );

              if (missingWrite.length > 0) {
                return yield* new ApiServiceScopeMissing({
                  service: payload.target,
                  scopes: [...missingWrite],
                });
              }

              if (
                payload.source.type === "service" &&
                payload.retryOf === undefined
              ) {
                const sourceIdentity = find(payload.source.service);

                if (sourceIdentity === null) return yield* notFound();

                const sourceService = yield* serviceOr(
                  music.get(payload.source.service),
                  payload.source.service,
                );
                const requiredRead =
                  payload.source.service === "lastfm" ||
                  sourceService.auth.scopes.read.length === 0
                    ? []
                    : sourceService.auth.scopes.read;
                const missingRead = missingScopes(
                  sourceIdentity.scopes,
                  requiredRead,
                );

                if (missingRead.length > 0) {
                  return yield* new ApiServiceScopeMissing({
                    service: payload.source.service,
                    scopes: [...missingRead],
                  });
                }
              }

              if (payload.retry !== undefined && payload.retryOf === undefined) {
                return yield* invalid(
                  "A retry plan can only come from an earlier job.",
                );
              }

              const jobs = yield* Jobs;
              let nextParams = payload;

              if (payload.retryOf !== undefined) {
                const previous = yield* jobs.owned(account.id, payload.retryOf);

                if (
                  previous === null ||
                  (previous.kind !== "transfer" && previous.kind !== "restore")
                ) {
                  return yield* invalid("That job is not a transfer.");
                }

                if (!isTerminal(previous.status)) {
                  return yield* invalid("That transfer is still running.");
                }

                const previousParams = decodeParams(previous.paramsJson);

                if (
                  previousParams === null ||
                  previousParams.target !== payload.target
                ) {
                  return yield* invalid(
                    "A retry must use the same target as the earlier transfer.",
                  );
                }

                const previousResult = decodeResult(previous.resultJson);

                if (previousResult === null || previousResult.failed === 0) {
                  return yield* invalid(
                    "That transfer has no failed rows to retry.",
                  );
                }

                const hubs = yield* JobHubs;
                const hub = hubs.forJob(previous.id);
                const failedRows: JobItem[] = [];
                let cursor: number | null = null;

                do {
                  const page = yield* attempt(
                    "job-hub",
                    "Could not read the failed rows",
                    () => hub.items({ status: "failed", cursor, limit: 500 }),
                  );

                  failedRows.push(...page.items);
                  cursor = page.nextCursor;
                } while (cursor !== null);

                const groups = new Map<string, TrackRef[]>();

                for (const row of failedRows) {
                  if (row.chosen === null) continue;

                  const key = sourceItemKey(row.source);
                  const chosen = decodeTrack(row.chosen);

                  if (key === null || chosen === null) continue;

                  const tracks = groups.get(key) ?? [];

                  tracks.push(chosen);
                  groups.set(key, tracks);
                }

                const playlists: TransferRetryPlan["playlists"][number][] = [];
                const likedTracks: TransferRetryPlan["likedTracks"][number][] = [];
                const savedAlbums: TransferRetryPlan["savedAlbums"][number][] = [];
                const followedArtists: TransferRetryPlan["followedArtists"][number][] = [];

                for (const item of previousResult.items) {
                  switch (item.kind) {
                    case "playlist": {
                      const tracks = groups.get(item.key) ?? [];

                      if (item.targetId !== null && tracks.length > 0) {
                        playlists.push({
                          key: item.key,
                          name: item.name,
                          url: item.url,
                          targetId: item.targetId,
                          tracks,
                        });
                      }

                      break;
                    }
                    case "liked-tracks":
                      likedTracks.push(...(groups.get(item.key) ?? []));
                      break;
                    case "saved-albums":
                      savedAlbums.push(
                        ...item.failed.flatMap((failure) => {
                          const album = decodeAlbum(failure.track);

                          return album === null ? [] : [album];
                        }),
                      );
                      break;
                    case "followed-artists":
                      followedArtists.push(
                        ...item.failed.flatMap((failure) => {
                          const artist = decodeArtist(failure.track);

                          return artist === null ? [] : [artist];
                        }),
                      );
                      break;
                  }
                }

                const total =
                  playlists.length +
                  likedTracks.length +
                  savedAlbums.length +
                  followedArtists.length;

                if (total === 0) {
                  return yield* invalid(
                    "That transfer has no failed rows this build can retry.",
                  );
                }

                const plan: TransferRetryPlan = {
                  playlists,
                  likedTracks,
                  savedAlbums,
                  followedArtists,
                };

                nextParams = { ...payload, retry: plan };
              }

              return toRecord(
                yield* jobs.create({
                  accountId: account.id,
                  kind:
                    nextParams.source.type === "archive"
                      ? "restore"
                      : "transfer",
                  // The endpoint schema decoded this payload and it is JSON-shaped.
                  params: nextParams,
                }),
              );
            }).pipe(Effect.provide(requestLive(env, account.id))),
          );
        }),
      )
      .handle("sources", ({ request, query }) =>
        withAccount(request, ({ account }) =>
          Effect.gen(function* () {
              const flags = yield* Flags;

              if (!(yield* flags.isEnabled("feature-transfers"))) {
                return yield* notFound();
              }

              if (!(yield* flags.isServiceEnabled(query.service))) {
                return yield* notFound();
              }

              const identities = yield* Identities;
              const identity =
                (yield* identities.listByAccount(account.id)).find(
                  (candidate) =>
                    candidate.service === query.service &&
                    candidate.status !== "revoked",
                ) ?? null;

              if (identity === null) return yield* notFound();

              const music = yield* MusicServices;
              const service = yield* serviceOr(
                music.get(query.service),
                query.service,
              );
              const reader: LibraryReader | null = Option.getOrNull(
                service.libraryRead,
              );

              if (reader === null) {
                return yield* new ApiServiceNotSupported({
                  service: query.service,
                  capability: "library",
                });
              }

              const tokens = yield* IdentityTokens;
              const token = yield* serviceOr(
                tokens.get(identity),
                query.service,
              );
              const connection = connectionFrom(identity, token.accessToken);

              const playlists = yield* serviceOr(
                Stream.runCollect(reader.playlists(connection)).pipe(
                  Effect.map((pages) => pages.flat()),
                ),
                query.service,
              );
              const library = service.capabilities.library;
              // A service that can report totals answers without paging the
              // library; the rest fall back to counting their pages.
              const known =
                reader.counts === undefined
                  ? {
                      likedTracks: null,
                      savedAlbums: null,
                      followedArtists: null,
                    }
                  : yield* serviceOr(reader.counts(connection), query.service);

              const [likedTracks, savedAlbums, followedArtists] =
                yield* serviceOr(
                  Effect.all(
                    [
                      countCategory(
                        library.likedTracks !== "none",
                        known.likedTracks,
                        () => reader.likedTracks(connection),
                      ),
                      countCategory(
                        library.savedAlbums !== "none",
                        known.savedAlbums,
                        () => reader.savedAlbums(connection),
                      ),
                      countCategory(
                        library.followedArtists !== "none",
                        known.followedArtists,
                        () => reader.followedArtists(connection),
                      ),
                    ],
                    { concurrency: 3 },
                  ),
                  query.service,
                );

              return {
                service: query.service,
                playlists: [...playlists],
                counts: { likedTracks, savedAlbums, followedArtists },
              };
            }).pipe(Effect.provide(requestLive(env, account.id))),
        ),
      )
      .handle("catalogSearch", ({ request, query }) =>
        withAccount(request, ({ account }) =>
          Effect.gen(function* () {
              const flags = yield* Flags;

              if (!(yield* flags.isEnabled("feature-transfers"))) {
                return yield* notFound();
              }

              if (!(yield* flags.isServiceEnabled(query.service))) {
                return yield* notFound();
              }

              const identities = yield* Identities;
              const identity =
                (yield* identities.listByAccount(account.id)).find(
                  (candidate) =>
                    candidate.service === query.service &&
                    candidate.status !== "revoked",
                ) ?? null;

              if (identity === null) return yield* notFound();

              const music = yield* MusicServices;
              const service = yield* serviceOr(
                music.get(query.service),
                query.service,
              );
              const catalog = Option.getOrNull(service.catalog);

              if (catalog === null) {
                return yield* new ApiServiceNotSupported({
                  service: query.service,
                  capability: "catalog",
                });
              }

              const tokens = yield* IdentityTokens;
              const token = yield* serviceOr(
                tokens.get(identity),
                query.service,
              );
              const connection = connectionFrom(identity, token.accessToken);
              const requested =
                query.limit !== undefined && Number.isFinite(query.limit)
                  ? Math.max(1, Math.min(50, Math.floor(query.limit)))
                  : 10;
              const pages = yield* serviceOr(
                Stream.runCollect(
                  catalog.search(connection, {
                    text: query.q,
                    limit: requested,
                  }),
                ),
                query.service,
              );
              const tracks: TrackRef[] = pages
                .flat()
                .slice(0, requested);

              const result: CatalogSearch = { tracks };

              return result;
            }).pipe(Effect.provide(requestLive(env, account.id))),
        ),
      )
      .handle("review", ({ request, params, payload }) =>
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
              const jobs = yield* Jobs;
              const job = yield* jobs.owned(account.id, params.id);

              if (
                job === null ||
                (job.kind !== "transfer" && job.kind !== "restore")
              ) {
                return yield* notFound();
              }

              if (job.status !== "needs_review") {
                return yield* new HttpApiError.Conflict({});
              }

              const jobParams = decodeParams(job.paramsJson);

              if (jobParams === null) {
                return yield* invalid("This job's parameters cannot be read.");
              }

              const hubs = yield* JobHubs;
              const hub = hubs.forJob(job.id);
              const answer: ReviewSubmission = payload;

              const pending = [
                ...(yield* attempt(
                  "job-hub",
                  "Could not read the review rows",
                  () => reviewItems(hub, "review"),
                )),
                ...(yield* attempt(
                  "job-hub",
                  "Could not read the missing rows",
                  () => reviewItems(hub, "missing"),
                )),
              ].flatMap((value) => {
                const row = asRow(value);

                return row === null ? [] : [row];
              });

              const decisions = new Map(
                answer.decisions.map((entry) => [entry.itemKey, entry.decision]),
              );
              const updates: JobItemInput[] = [];

              for (const row of pending) {
                const decision = decisions.get(row.itemKey);

                if (decision === undefined) {
                  return yield* invalid(
                    `${row.itemKey} still needs a review decision.`,
                  );
                }

                if ("skip" in decision) {
                  updates.push({
                    itemKey: row.itemKey,
                    status: "skipped",
                    source: row.source as JobJson,
                    chosen: null,
                    candidates: row.candidates as readonly JobJson[],
                  });
                  continue;
                }

                if ("manual" in decision) {
                  if (decision.manual.service !== jobParams.target) {
                    return yield* invalid(
                      "A manually chosen track must come from the target service.",
                    );
                  }

                  updates.push({
                    itemKey: row.itemKey,
                    status: "matched",
                    source: row.source as JobJson,
                    chosen: decision.manual,
                    candidates: row.candidates as readonly JobJson[],
                  });
                  continue;
                }

                const chosen = row.candidates
                  .map(decodeTrack)
                  .find(
                    (candidate): candidate is TrackRef =>
                      candidate !== null && candidate.id === decision.choose,
                  );

                if (chosen === undefined) {
                  return yield* invalid(
                    "The chosen track is not one of that row's candidates.",
                  );
                }

                updates.push({
                  itemKey: row.itemKey,
                  status: "matched",
                  source: row.source as JobJson,
                  chosen,
                  candidates: row.candidates as readonly JobJson[],
                });
              }

              yield* attempt("job-hub", "Could not store the review", () =>
                hub.putItemRows(updates),
              );

              const instanceId = job.workflowInstanceId ?? job.id;

              yield* attempt(
                "transfer-workflow",
                "Could not release the review",
                () =>
                  // SAFETY: `TRANSFER` is typed `Workflow<unknown>`; the
                  // instance's `sendEvent` payload is validated above.
                  env.TRANSFER.get(instanceId).then((instance) =>
                    instance.sendEvent({
                      type: "review-submitted",
                      payload: {
                        decisions: answer.decisions,
                      },
                    }),
                  ),
              );

              const detail = yield* jobs.detailFor(account.id, job.id);

              return detail === null
                ? toRecord(job)
                : toRecord(detail.job, detail.snapshot);
            }),
          );
        }),
      )
      .handle("report", ({ request, params }) =>
        withAccount(request, ({ account }) =>
          Effect.gen(function* () {
            const jobs = yield* Jobs;
            const job = yield* jobs.owned(account.id, params.id);

            if (
              job === null ||
              (job.kind !== "transfer" && job.kind !== "restore")
            ) {
              return yield* notFound();
            }

            const object = yield* attempt(
              "files",
              "Could not read the transfer report",
              () =>
                env.FILES.get(`backups/${account.id}/${job.id}-report.csv`),
            );

            if (object === null) return yield* notFound();

            return yield* attempt(
              "files",
              "Could not read the transfer report",
              () => object.text(),
            );
          }),
        ),
      ),
  );
};

