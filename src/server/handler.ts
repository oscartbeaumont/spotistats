import { env } from "cloudflare:workers";
import { Effect, Layer } from "effect";
import { HttpRouter, HttpServer } from "effect/http";
import { HttpApiBuilder } from "effect/http-api";

import { Api, UpstreamError } from "~/api";

import { AccountGroupLive, SessionGroupLive, withAccount } from "./api";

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
import { StatsGroupLive, type RankingsResolver } from "./handlers/stats";
import { TransferGroupLive } from "./handlers/transfers";
import { ImportGroupLive } from "./imports/api";
import { JobGroupLive } from "./jobs/api";
import { JobHubsLive } from "./jobs/hub";
import { JobsLive } from "./jobs/jobs";
import { createJobLiveHandler } from "./jobs/live";
import { JobWorkflowsLive } from "./jobs/workflows";
import { createNowPlayingHandler } from "./nowPlaying";
import { ProfileService } from "./profiles";
import { Rankings } from "./rankings";
import { musicServices } from "./services";
import { MusicServices } from "./services/registry";
import { IdentityTokens } from "./services/tokens";
import { Session } from "./session";
import { SpotifyLive } from "./spotify";
import { SyncConsumer } from "./sync/consumer";
import { DailyMaintenance } from "./sync/daily";
import { queueBinding, SyncQueueLive, SyncScheduler } from "./sync/scheduler";
import { TrackingLive } from "./tracking";
import { UserStoresLive } from "./userStore/client";

/**
 * The Effect runtime for the worker.
 *
 * `ServicesLive` provides the database, Spotify and tracking services for the
 * queue and cron handlers. `apiHandler` is the fetch-shaped handler for the
 * shared `HttpApi`. This is the only server module that reads the worker
 * bindings, so the services and their tests take their inputs explicitly.
 */

/** The credentials the OAuth handshake and token endpoint share. */
export const statsOAuthConfig = {
  clientId: env.SPOTIFY_CLIENT_ID,
  clientSecret: env.SPOTIFY_CLIENT_SECRET,
} as const;

const DatabaseLayer = DatabaseLive(env.DB);

const PlatformLive = Layer.merge(
  DatabaseLayer,
  SpotifyLive(statsOAuthConfig),
);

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
  TrackingLive(env.SPOTISTATS_QUEUE).pipe(Layer.provide(PlatformLive)),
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
 * Native rankings for Top music (T30). The stats group takes a plain resolver
 * so it does not grow the whole upstream stack as a requirement; this layer
 * carries the service registry, the token store and the identities it needs.
 *
 * The registry is built with that
 * account's Flags targeting key, so a service enabled for one person is
 * readable by that person's ranking (ARCHITECTURE §9). Built per call because
 * the key belongs to the request, and only a ranking request pays for it.
 */
const rankingsLayer = (accountId: string) => {
  const music = MusicServices.layer(syncMusicServices).pipe(
    Layer.provide(Flags.layer(workerEnv, accountId)),
  );
  const tokens = IdentityTokens.layer().pipe(
    Layer.provideMerge(music),
    Layer.provideMerge(EnvLive),
    Layer.provideMerge(Identities.layer.pipe(Layer.provide(DatabaseLayer))),
  );

  return Rankings.layer.pipe(Layer.provide(tokens));
};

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

export const MaintenanceLive = SyncLayers.pipe(Layer.provideMerge(WorkerBase));

const AppLive = HttpApiBuilder.layer(Api).pipe(
  Layer.provideMerge(AccountGroupLive),
  Layer.provideMerge(ConfigGroupLive(env)),
  Layer.provideMerge(SessionGroupLive(env)),
  Layer.provideMerge(MergeGroupLive(workerEnv)),
  Layer.provideMerge(ProfileGroupLive(env, requestAccount)),
  Layer.provideMerge(ConnectionsGroupLive(env, requestAccount)),
  // The manual refresh only queues; the consumer started by the queue binding
  // does the upstream call (T13).
  Layer.provideMerge(SyncQueueLive(queueBinding(env.SPOTISTATS_QUEUE))),
  Layer.provideMerge(ProfileLive),
  Layer.provideMerge(StatsGroupLive(requestAccount, rankingsResolver)),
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

export const apiHandler = HttpRouter.toWebHandler(AppLive, {
  disableLogger: false,
}).handler;
