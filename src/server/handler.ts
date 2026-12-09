import { env } from "cloudflare:workers";
import { Effect, Layer, Option, Schema } from "effect";
import { HttpRouter, HttpServer } from "effect/http";
import { HttpApiBuilder } from "effect/http-api";

import { Api, UpstreamError } from "~/api";

import { SessionGroupLive, withAccount } from "./api";

export { sessionView } from "./api";
import { DatabaseLive } from "./db";
import { Accounts } from "./db/accounts";
import { Identities } from "./db/identities";
import { Jobs as JobsRepo } from "./db/jobs";
import { OAuthStates } from "./db/oauthStates";
import { Profiles as ProfilesRepo } from "./db/profiles";
import { Sessions } from "./db/sessions";
import { Usernames } from "./db/usernames";
import { CloudflareEnvLive, type Env } from "./env";
import { Flags } from "./flags";
import { BackupGroupLive } from "./handlers/backups";
import { ConfigGroupLive } from "./handlers/config";
import { ConnectionsGroupLive } from "./handlers/connections";
import { MergeGroupLive } from "./handlers/merge";
import { ProfileGroupLive } from "./handlers/profiles";
import {
  StatsGroupLive,
  type ArtistImageResolver,
  type RankingsResolver,
} from "./handlers/stats";
import { TransferGroupLive } from "./handlers/transfers";
import { ImportGroupLive } from "./imports/api";
import { JobGroupLive } from "./jobs/api";
import { JobHubsLive } from "./jobs/hub";
import { JobsLive } from "./jobs/jobs";
import { createJobLiveHandler } from "./jobs/live";
import { JobWorkflowsLive } from "./jobs/workflows";
import { createNowPlayingHandler } from "./nowPlaying";
import { createPlaybackTokenHandler } from "./playbackToken";
import { ProfileService } from "./profiles";
import { Rankings } from "./rankings";
import { musicServices } from "./services";
import { MusicServices } from "./services/registry";
import { IdentityTokens } from "./services/tokens";
import { Session } from "./session";
import { SyncConsumer } from "./sync/consumer";
import { DailyMaintenance } from "./sync/daily";
import { queueBinding, SyncQueueLive, SyncScheduler } from "./sync/scheduler";
import type {
  ArtistImageSource,
  ArtistImageUpdate,
} from "./userStore/artistImages";
import { UserStoresLive } from "./userStore/client";

/**
 * The Effect runtime for the worker.
 *
 * `ServicesLive` provides the database and the job services for the queue and
 * cron handlers. `apiHandler` is the fetch-shaped handler for the shared
 * `HttpApi`. This is the only server module that reads the worker bindings, so
 * the services and their tests take their inputs explicitly.
 */

const DatabaseLayer = DatabaseLive(env.DB);

const PlatformLive = DatabaseLayer;

/**
 * The global repositories and the session service built on them. The session
 * group also reads identities directly, so `provideMerge` keeps the
 * repositories available to the API as well as to `Session`.
 */
const DataLive = Layer.mergeAll(
  Accounts.layer,
  Identities.layer,
  Sessions.layer,
).pipe(Layer.provide(DatabaseLayer));

const SessionLive = Session.layer.pipe(Layer.provideMerge(DataLive));

/**
 * The generated `Cloudflare.Env` forgets the class of a self-referencing
 * Durable Object binding (T01), so `src/server/env.ts` is the accurate shape.
 * This is the worker boundary where the platform value is asserted against it.
 */
// oxlint-disable-next-line quality/no-chained-type-assertions -- generated bindings lose the DO classes
const workerEnv = env as unknown as Env;

const JobHubsLayer = JobHubsLive(workerEnv);

/** `Jobs` also needs the hub and the workflow bindings it drives. */
const JobServicesLive = JobsLive({ bucket: workerEnv.FILES }).pipe(
  Layer.provide(JobHubsLayer),
  Layer.provide(JobWorkflowsLive(workerEnv)),
  Layer.provide(PlatformLive),
);

export const ServicesLive = Layer.mergeAll(
  PlatformLive,
  SessionLive,
  JobServicesLive,
  JobHubsLayer,
);

/**
 * The stats reads run for the account behind the request's session cookie, so
 * one response is always one account's view. `withAccount` turns a missing or
 * expired session into the declared 401 the client signs out on.
 */
const requestAccount = (request: Parameters<typeof withAccount>[0]) =>
  withAccount(request, ({ account }) => Effect.succeed(account.id));

/**
 * Profile settings and usernames run on the global repositories plus the
 * account's UserStore for the public summary. The UserStore binding reaches
 * this layer from the same place every other one does.
 */
const ProfileLive = ProfileService.layer.pipe(
  Layer.provideMerge(
    Layer.mergeAll(ProfilesRepo.layer, Usernames.layer, Accounts.layer),
  ),
  Layer.provide(DatabaseLayer),
);

// T01 declares the Durable Objects by worker name, so the generated
// `Cloudflare.Env` forgets their classes; `env.ts` carries the hand-written
// shape the rest of the server compiles against.
// oxlint-disable-next-line quality/no-chained-type-assertions -- generated bindings lose the DO classes
const EnvLive = CloudflareEnvLive(env as unknown as Env);

/**
 * The sync engine's layers (T13).
 *
 * The scheduler and the consumer are given the `sync` flags targeting key: a
 * trigger has no request account, and a service flag is rolled out to everyone
 * at launch. Each layer is built per Worker run, so a flag change is picked up
 * by the next trigger rather than at deploy time.
 */
const syncMusicServices = musicServices(workerEnv);

const SyncMusicLive = MusicServices.layer(syncMusicServices).pipe(
  Layer.provide(Flags.layer(workerEnv, "sync")),
);

/** The token store, unsealing a credential before each service call. */
const SyncTokensLive = IdentityTokens.layer().pipe(
  Layer.provideMerge(SyncMusicLive),
  Layer.provideMerge(EnvLive),
);

/**
 * The per-account upstream stack: the service registry under that account's
 * flags, the token store that unseals a credential, and the identities both
 * read. Built once per call because the flag key belongs to the request.
 */
const accountMusicLayer = (accountId: string) => {
  const music = MusicServices.layer(syncMusicServices).pipe(
    Layer.provide(Flags.layer(workerEnv, accountId)),
  );

  return IdentityTokens.layer().pipe(
    Layer.provideMerge(music),
    Layer.provideMerge(EnvLive),
    Layer.provideMerge(Identities.layer.pipe(Layer.provide(DatabaseLayer))),
  );
};

/**
 * Native rankings for Top music (T30). The stats group takes a plain resolver
 * so it does not grow the whole upstream stack as a requirement; this layer
 * carries the service registry, the token store and the identities it needs.
 *
 * The registry is built with that account's Flags targeting key, so a service
 * enabled for one person is readable by that person's ranking (ARCHITECTURE
 * §9). Built per call because the key belongs to the request, and only a
 * ranking request pays for it.
 */
const rankingsLayer = (accountId: string) =>
  Rankings.layer.pipe(Layer.provide(accountMusicLayer(accountId)));

const rankingsResolver: RankingsResolver = (request) =>
  Effect.flatMap(Rankings, (rankings) =>
    rankings.top(request.accountId, {
      service: request.source,
      kind: request.kind,
      range: request.range,
      limit: request.limit,
      offset: request.offset,
    }),
  ).pipe(
    Effect.provide(rankingsLayer(request.accountId)),
    // Building the D1 client is the only ConfigError in this layer, and it
    // cannot happen with an explicit binding; report it as an outage, not a
    // crash if it ever does.
    Effect.catchTag("ConfigError", () =>
      Effect.fail(
        new UpstreamError({
          service: request.source,
          message: "The ranking service could not start.",
          status: null,
        }),
      ),
    ),
  );

/** A portrait RPC failed; the page simply has no portrait for that row. */
class ArtistImageStoreError extends Schema.TaggedError<
  ArtistImageStoreError,
  { readonly brand: unique symbol }
>()("ArtistImageStoreError", {
  message: Schema.String,
}) {}

/**
 * Real artist portraits for the Top music list (lazy).
 *
 * History rows only carry display names, so the store is asked first: a
 * portrait cached by an earlier lookup is already enough. For the remainder,
 * only artists with a stored Spotify ref are sent to Spotify's batch endpoint,
 * and an answer is written back so the next page reads it locally. Every step
 * degrades to "no portrait": a locked or unattached account still renders its
 * list, just with the stored cover art.
 */
const artistImageResolver: ArtistImageResolver = (request) =>
  Effect.gen(function* () {
    const names = [
      ...new Map(
        request.names
          .map((name) => name.trim())
          .filter((name) => name !== "" && name.length <= 200)
          .map((name) => [name.toLowerCase(), name] as const),
      ).values(),
    ].slice(0, 50);

    if (names.length === 0) return [];

    const store = workerEnv.USER_STORE.get(
      workerEnv.USER_STORE.idFromName(request.accountId),
    );
    const stored = yield* Effect.tryPromise({
      try: () => store.artistImages(names),
      catch: (cause) =>
        new ArtistImageStoreError({
          message: cause instanceof Error ? cause.message : String(cause),
        }),
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning(`Artist image read failed: ${String(cause)}`).pipe(
          Effect.as([] as ReadonlyArray<ArtistImageSource>),
        ),
      ),
    );

    interface Lookup {
      imageUrl: string | null;
      spotifyId: string | null;
    }

    const lookup = new Map<string, Lookup>();

    for (const row of stored) {
      const key = row.name.trim().toLowerCase();
      const entry: Lookup = lookup.get(key) ?? {
        imageUrl: null,
        spotifyId: null,
      };

      // The first stored portrait wins, and the first Spotify ref is the id
      // a catalog lookup asks for.
      if (entry.imageUrl === null && row.imageUrl !== null) {
        entry.imageUrl = row.imageUrl;
      }

      if (
        entry.spotifyId === null &&
        row.service === "spotify" &&
        row.externalId !== ""
      ) {
        entry.spotifyId = row.externalId;
      }

      lookup.set(key, entry);
    }

    const pending: Lookup[] = [];
    const ids = new Set<string>();

    for (const name of names) {
      const entry = lookup.get(name.toLowerCase());

      if (entry === undefined || entry.imageUrl !== null) continue;

      // No Spotify ref means a lookup would have to invent an id; the stored
      // cover art is the honest answer for that artist.
      if (entry.spotifyId === null) continue;

      pending.push(entry);
      ids.add(entry.spotifyId);
    }

    if (pending.length > 0) {
      const remote = yield* Effect.gen(function* () {
        const music = yield* MusicServices;
        const identities = yield* Identities;
        const tokens = yield* IdentityTokens;
        const identity = (
          yield* identities.listByAccount(request.accountId)
        ).find((candidate) => candidate.service === "spotify");

        if (identity === undefined) {
          return [] as ReadonlyArray<{
            readonly id: string;
            readonly imageUrl: string | null;
          }>;
        }

        const spotify = yield* music.get("spotify");
        const load = Option.getOrNull(spotify.catalog)?.artistImagesById;

        if (load === undefined) {
          return [] as ReadonlyArray<{
            readonly id: string;
            readonly imageUrl: string | null;
          }>;
        }

        const access = yield* tokens.get(identity);

        return yield* load(
          {
            identityId: identity.id,
            externalUserId: identity.externalUserId,
            accessToken: access.accessToken,
            scopes: identity.scopes
              .split(/\s+/)
              .filter((scope) => scope !== ""),
          },
          [...ids],
        );
      }).pipe(
        // A disabled service, a dead token or an upstream outage all mean the
        // same thing here: the remaining rows keep their stored cover art.
        Effect.catchCause((cause) =>
          Effect.logWarning(`Artist image lookup failed: ${String(cause)}`).pipe(
            Effect.as(
              [] as ReadonlyArray<{
                readonly id: string;
                readonly imageUrl: string | null;
              }>,
            ),
          ),
        ),
      );

      const remoteById = new Map(
        remote.map((image) => [image.id, image.imageUrl] as const),
      );
      const writes: ArtistImageUpdate[] = [];

      for (const entry of pending) {
        const remoteUrl =
          entry.spotifyId === null
            ? null
            : (remoteById.get(entry.spotifyId) ?? null);

        if (remoteUrl === null || entry.spotifyId === null) continue;

        entry.imageUrl = remoteUrl;
        writes.push({
          service: "spotify",
          externalId: entry.spotifyId,
          imageUrl: remoteUrl,
        });
      }

      if (writes.length > 0) {
        yield* Effect.tryPromise({
          try: () => store.rememberArtistImages(writes),
          catch: (cause) =>
            new ArtistImageStoreError({
              message: cause instanceof Error ? cause.message : String(cause),
            }),
        }).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning(
              `Artist image cache write failed: ${String(cause)}`,
            ),
          ),
        );
      }
    }

    return names.flatMap((name) => {
      const entry = lookup.get(name.toLowerCase());

      // The requested name is echoed back, so the page can pair the portrait
      // with the row it asked about even when the stored casing differs.
      return entry === undefined || entry.imageUrl === null
        ? []
        : [{ name, imageUrl: entry.imageUrl }];
    });
  }).pipe(
    Effect.provide(accountMusicLayer(request.accountId)),
    Effect.catchCause((cause) =>
      Effect.logWarning(`Artist image resolver failed: ${String(cause)}`).pipe(
        Effect.as(
          [] as ReadonlyArray<{
            readonly name: string;
            readonly imageUrl: string;
          }>,
        ),
      ),
    ),
  );

const SyncLayers = Layer.mergeAll(
  SyncScheduler.layer({
    source: workerEnv,
    services: syncMusicServices,
    queue: queueBinding(env.SPOTISTATS_QUEUE),
  }),
  SyncConsumer.layer().pipe(
    Layer.provideMerge(Layer.mergeAll(SyncMusicLive, SyncTokensLive)),
  ),
  // The sweep reads the job rows directly; `JobsLive` above is the API
  // service built on the same repository, not the repository itself. The
  // session and OAuth-state sweeps use their own repositories.
  DailyMaintenance.layer({ source: workerEnv, services: syncMusicServices }).pipe(
    Layer.provide(
      Layer.mergeAll(
        JobsRepo.layer,
        OAuthStates.layer,
        Sessions.layer,
      ).pipe(Layer.provide(DatabaseLayer)),
    ),
  ),
);

/**
 * The queue and cron services. The 15-minute cron runs the fan-out and the
 * daily one the sweep; one layer carries both so the worker entry names a
 * single dependency.
 */
const WorkerBase = Layer.mergeAll(ServicesLive, ProfileLive).pipe(
  Layer.provideMerge(UserStoresLive),
  Layer.provideMerge(EnvLive),
);

export const WorkerServicesLive = SyncLayers.pipe(
  Layer.provideMerge(WorkerBase),
);

const AppLive = HttpApiBuilder.layer(Api).pipe(
  Layer.provideMerge(ConfigGroupLive(env)),
  Layer.provideMerge(SessionGroupLive(env)),
  Layer.provideMerge(MergeGroupLive(workerEnv)),
  Layer.provideMerge(ProfileGroupLive(env, requestAccount)),
  Layer.provideMerge(ConnectionsGroupLive(env, requestAccount)),
  // The manual refresh only queues; the consumer started by the queue binding
  // does the upstream call (T13).
  Layer.provideMerge(SyncQueueLive(queueBinding(env.SPOTISTATS_QUEUE))),
  Layer.provideMerge(ProfileLive),
  Layer.provideMerge(
    StatsGroupLive(requestAccount, rankingsResolver, artistImageResolver),
  ),
  Layer.provideMerge(JobGroupLive(workerEnv)),
  Layer.provideMerge(ImportGroupLive(workerEnv)),
  Layer.provideMerge(TransferGroupLive(workerEnv)),
  Layer.provideMerge(BackupGroupLive(workerEnv)),
  Layer.provideMerge(ServicesLive),
  // The DO namespaces are typed by `env.ts`, not the generated bindings.
  Layer.provideMerge(UserStoresLive),
  Layer.provideMerge(EnvLive),
  Layer.provideMerge(HttpServer.layerServices),
);

/** `GET /api/jobs/:id/live`; see `jobs/live.ts` for why it bypasses the API. */
export const handleJobLive = createJobLiveHandler(workerEnv);

/** `GET /api/now-playing`; the overview polls it every 15 seconds (T29). */
export const handleNowPlaying = createNowPlayingHandler(workerEnv);

/** `GET /api/spotify/playback-token`; Rewind's browser player (T35). */
export const handlePlaybackToken = createPlaybackTokenHandler(workerEnv);

export const apiHandler = HttpRouter.toWebHandler(AppLive, {
  disableLogger: false,
}).handler;
