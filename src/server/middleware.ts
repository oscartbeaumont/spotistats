import { env } from "cloudflare:workers";
import { Effect, Layer } from "effect";

import { createAdminHandler } from "./admin";
import { createAuthHandler } from "./auth/routes";
import { createBackupRoutes } from "./backups/routes";
import { createAppleHandler } from "./handlers/apple";
import { createDevSessionHandler } from "./devSession";
import type { Env } from "./env";
import {
  ServicesLive,
  apiHandler,
  handleJobLive,
  handleNowPlaying,
  sessionView,
  statsOAuthConfig,
} from "./handler";
import { DatabaseLive } from "./db";
import { Accounts } from "./db/accounts";
import { Profiles as ProfilesRepo } from "./db/profiles";
import { Usernames } from "./db/usernames";
import { CloudflareEnvLive } from "./env";
import { Flags } from "./flags";
import { createMiddleware, type PublicProfilePage } from "./middleware-core";
import { statsCallback, statsLogin } from "./oauth";
import { createOgHandler } from "./og/handler";
import { isPostHogPath, proxyPostHog } from "./posthog";
import {
  parsePublicProfilePath,
  ProfileService,
  publicProfilePage,
} from "./profiles";
import { musicServices } from "./services";
import { UserStoresLive } from "./userStore/client";

/**
 * Start-mode middleware.
 *
 * This wires the real routes into `createMiddleware`; the middleware itself is
 * kept in `middleware-core` so it does not import the worker runtime.
 *
 * The vars are read per request. They live in the deployment, so a flip already
 * needs a redeploy, and reading them here keeps them out of the page render.
 */

/**
 * The generic OAuth routes read the database and the service list per request,
 * so they are built here with the Worker's bindings rather than imported with
 * the page render. `env` doubles as the `FlagsSource` the registry reads.
 * Building the handler is only assembling layers, so doing it per request keeps
 * module evaluation free of binding reads.
 */
// The generated `Cloudflare.Env` forgets the class of a self-referencing
// Durable Object binding (T01), so the hand-written `Env` is the accurate shape
// at this boundary.
// oxlint-disable-next-line quality/no-chained-type-assertions -- generated bindings lose the DO classes
const workerEnv = env as unknown as Env;

/** The backup upload and download share the session layer the API uses. */
const backupRoutes = createBackupRoutes(workerEnv);

const authHandler = (request: Request) =>
  createAuthHandler({
    db: env.DB,
    services: musicServices(workerEnv),
    flags: env,
    tokenKey: env.TOKEN_ENCRYPTION_KEY,
    publicOrigin: env.PUBLIC_ORIGIN,
  })(request);

/**
 * The public page's data. It is built once at module scope like the other
 * routes: this only assembles layers, and the bindings are read per request.
 */
const profilePlatform = Layer.merge(DatabaseLive(env.DB), CloudflareEnvLive(workerEnv));

const publicProfileService = ProfileService.layer.pipe(
  Layer.provide(
    Layer.mergeAll(
      ProfilesRepo.layer.pipe(Layer.provide(profilePlatform)),
      Usernames.layer.pipe(Layer.provide(profilePlatform)),
      Accounts.layer.pipe(Layer.provide(profilePlatform)),
      UserStoresLive.pipe(Layer.provide(profilePlatform)),
    ),
  ),
);

/**
 * `feature-public-profiles` for the page. A public request has no account to
 * target, so it uses the reserved anonymous key, exactly as the share card
 * route does (T24). A disabled feature is a miss, not an explanation.
 */
const publicProfilesEnabled = () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const flags = yield* Flags;

      return yield* flags.isEnabled("feature-public-profiles");
    }).pipe(Effect.provide(Flags.layer(env, "anonymous"))),
  );

/**
 * The SSR lookup behind `GET /@name`. It answers null for every other path so
 * the middleware can call it on each request without a route table of its own.
 */
const resolvePublicProfile = async (
  request: Request,
): Promise<PublicProfilePage | null> => {
  const username = parsePublicProfilePath(new URL(request.url).pathname);

  if (username === null) return null;

  if (!(await publicProfilesEnabled())) {
    return {
      _tag: "miss",
      // A miss is never cached: a name that goes private must disappear.
      cacheControl: "no-store",
    };
  }

  const resolution = await Effect.runPromise(
    Effect.gen(function* () {
      const profiles = yield* ProfileService;

      return yield* profiles.resolvePublic(username);
    }).pipe(Effect.provide(publicProfileService)),
  );

  return publicProfilePage(resolution);
};

export default createMiddleware(
  {
    statsLogin: (request) => statsLogin(request, statsOAuthConfig),
    statsCallback: (request) =>
      Effect.runPromise(
        statsCallback(request, statsOAuthConfig).pipe(
          Effect.provide(ServicesLive),
          Effect.orDie,
        ),
      ),
    handleJobLive,
    handleBackupRoute: async (request) =>
      (await backupRoutes.upload(request)) ?? (await backupRoutes.download(request)),
    handleNowPlaying,
    authHandler,
    adminHandler: createAdminHandler({
      db: env.DB,
      adminToken: env.ADMIN_TOKEN,
      legacyMigration: workerEnv.LEGACY_MIGRATION,
    }),
    appleHandler: createAppleHandler({
      db: env.DB,
      flags: env,
      tokenKey: env.TOKEN_ENCRYPTION_KEY,
      bindings: workerEnv,
    }),
    // The generated bindings lose the self-referencing Durable Object classes
    // (T01); `env.ts` carries the accurate shape.
    // oxlint-disable-next-line quality/no-chained-type-assertions -- generated bindings lose the DO classes
    handleImage: createOgHandler(env as unknown as Env),
    apiHandler,
    // The page render reads the session from the same service the API uses,
    // so the HTML and the embedded snapshot cannot disagree.
    resolveSession: async (request) => {
      try {
        return await Effect.runPromise(
          sessionView(request, workerEnv).pipe(Effect.provide(ServicesLive)),
        );
      } catch (cause) {
        // A failed lookup is an outage, not a signed-out visitor. It is
        // logged here and answered with a 503 page by the middleware.
        console.error("Page session lookup failed", cause);
        throw cause;
      }
    },
    devSession: createDevSessionHandler(workerEnv),
    isPostHogPath,
    proxyPostHog,
    publicOrigin: env.PUBLIC_ORIGIN,
    // `FLAGS_OVERRIDE` exists only in development (T01), so its presence is the
    // Worker's one reliable "this is a local run" signal.
    isDevelopment: env.FLAGS_OVERRIDE !== undefined,
    resolvePublicProfile,
  },
  {
    maintenanceMode: () => env.MAINTENANCE_MODE,
    announcement: () => env.ANNOUNCEMENT,
  },
);
