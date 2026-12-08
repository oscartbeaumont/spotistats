import { env } from "cloudflare:workers";
import { Effect, Layer } from "effect";
import { HttpRouter, HttpServer } from "effect/http";
import { HttpApiBuilder } from "effect/http-api";

import { Api } from "~/api";

import { AccountGroupLive, SessionGroupLive, withAccount } from "./api";
import { DatabaseLive } from "./db";
import { Accounts } from "./db/accounts";
import { Identities } from "./db/identities";
import { Sessions } from "./db/sessions";
import { CloudflareEnvLive, type Env } from "./env";
import { ConfigGroupLive } from "./handlers/config";
import { StatsGroupLive } from "./handlers/stats";
import { JobGroupLive } from "./jobs/api";
import { JobHubsLive } from "./jobs/hub";
import { JobsLive } from "./jobs/jobs";
import { createJobLiveHandler } from "./jobs/live";
import { JobWorkflowsLive } from "./jobs/workflows";
import { Session } from "./session";
import { SpotifyLive } from "./spotify";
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
const JobServicesLive = JobsLive().pipe(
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
const statsAccount = (request: Parameters<typeof withAccount>[0]) =>
  withAccount(request, ({ account }) => Effect.succeed(account.id));

const AppLive = HttpApiBuilder.layer(Api).pipe(
  Layer.provideMerge(AccountGroupLive),
  Layer.provideMerge(ConfigGroupLive(env)),
  Layer.provideMerge(SessionGroupLive(env)),
  Layer.provideMerge(StatsGroupLive(statsAccount)),
  Layer.provideMerge(JobGroupLive(workerEnv)),
  Layer.provideMerge(ServicesLive),
  // T01 declares the Durable Objects by worker name, so the generated
  // `Cloudflare.Env` forgets their classes; `env.ts` carries the hand-written
  // shape the rest of the server compiles against.
  Layer.provideMerge(UserStoresLive),
  Layer.provideMerge(CloudflareEnvLive(workerEnv)),
  Layer.provideMerge(HttpServer.layerServices),
);

/** `GET /api/jobs/:id/live`; see `jobs/live.ts` for why it bypasses the API. */
export const handleJobLive = createJobLiveHandler(workerEnv);

export const apiHandler = HttpRouter.toWebHandler(AppLive, {
  disableLogger: false,
}).handler;
