import { env } from "cloudflare:workers";
import { Effect, Layer } from "effect";

import { UpstreamError } from "~/api";

import { createAdminHandler } from "./admin";
import { createAuthHandler } from "./auth/routes";
import { createBackupRoutes } from "./backups/routes";
import { createAppleHandler } from "./handlers/apple";
import { createHistoryExportRoutes } from "./handlers/stats";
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
import { Sessions } from "./db/sessions";
import { Usernames } from "./db/usernames";
import { CloudflareEnvLive } from "./env";
import { Flags } from "./flags";
import { createMiddleware, type PublicProfilePage } from "./middleware-core";
import { statsCallback, statsLogin } from "./oauth";
import { createOgHandler } from "./og/handler";
import { isPostHogPath, proxyPostHog } from "./posthog";
import { createSitemapHandler, sitemapProfileLimit } from "./sitemap";
import {
  parsePublicProfilePath,
  ProfileService,
  publicProfilePage,
} from "./profiles";
import { Session } from "./session";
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

/**
 * The history export streams a page at a time, so it is a raw route rather
 * than an `HttpApi` endpoint whose success value would be buffered whole.
 * It resolves the session the same way the backup download does.
 */
const historyExportSession = Session.layer.pipe(
  Layer.provide(
    Layer.mergeAll(Accounts.layer, Sessions.layer).pipe(
      Layer.provide(DatabaseLive(env.DB)),
    ),
  ),
);

const historyExports = createHistoryExportRoutes({
  resolveAccount: (request) =>
    Effect.gen(function* () {
      const session = yield* Session;
      const resolved = yield* session.resolve(request);

      return resolved === null ? null : resolved.account.id;
    }).pipe(
      Effect.provide(historyExportSession),
      // Building the D1 client is the only ConfigError in this layer and an
      // explicit binding makes it impossible; report it as an outage rather
      // than letting a defect escape the route.
      Effect.catchTag("ConfigError", () =>
        Effect.fail(
          new UpstreamError({
            service: "database",
            message: "Your history could not be exported. Try again.",
            status: null,
          }),
        ),
      ),
    ),
  store: (accountId) =>
    workerEnv.USER_STORE.get(workerEnv.USER_STORE.idFromName(accountId)),
});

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

/** The repository layer the sitemap reads; it shares the public page's platform. */
const publicProfileEntries = ProfilesRepo.layer.pipe(
  Layer.provide(profilePlatform),
);

/**
 * `GET /sitemap.xml`: the static public pages plus every published profile.
 * It reads the same flag the page does, so a pre-launch sitemap lists no
 * profile URLs that would answer 404.
 */
const sitemap = createSitemapHandler({
  origin: env.PUBLIC_ORIGIN,
  publicProfilesEnabled,
  listPublicProfiles: () =>
    Effect.runPromise(
      Effect.flatMap(ProfilesRepo, (profiles) =>
        profiles.listPublic(sitemapProfileLimit),
      ).pipe(Effect.provide(publicProfileEntries)),
    ),
});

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

/**
 * Whether this is a local run. `FLAGS_OVERRIDE` is provisioned only in
 * development (T01), so its presence is the one binding-level signal a local
 * deploy has; the dev sign-in needs more than that (see below).
 */
const isDevelopment = env.FLAGS_OVERRIDE !== undefined;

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
    handleHistoryExport: historyExports.handle,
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
    // The handler itself also requires `DEV_SESSION=on`; wiring it only in
    // development keeps the route out of a production build entirely. It is
    // deliberately not tied to `FLAGS_OVERRIDE`: a local run wants flags on
    // without necessarily growing an account-creating endpoint.
    devSession: isDevelopment ? createDevSessionHandler(workerEnv) : undefined,
    handleSitemap: sitemap,
    isPostHogPath,
    proxyPostHog,
    publicOrigin: env.PUBLIC_ORIGIN,
    isDevelopment,
    resolvePublicProfile,
  },
  {
    maintenanceMode: () => env.MAINTENANCE_MODE,
    announcement: () => env.ANNOUNCEMENT,
  },
);
