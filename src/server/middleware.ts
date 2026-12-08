import { env } from "cloudflare:workers";
import { Effect } from "effect";

import { createAuthHandler } from "./auth/routes";
import { createAppleHandler } from "./handlers/apple";
import type { Env } from "./env";
import {
  ServicesLive,
  apiHandler,
  handleJobLive,
  statsOAuthConfig,
} from "./handler";
import { createMiddleware } from "./middleware-core";
import { statsCallback, statsLogin } from "./oauth";
import { createOgHandler } from "./og/handler";
import { isPostHogPath, proxyPostHog } from "./posthog";
import { musicServices } from "./services";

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

const authHandler = (request: Request) =>
  createAuthHandler({
    db: env.DB,
    services: musicServices(workerEnv),
    flags: env,
    tokenKey: env.TOKEN_ENCRYPTION_KEY,
    publicOrigin: env.PUBLIC_ORIGIN,
  })(request);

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
    authHandler,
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
    isPostHogPath,
    proxyPostHog,
    publicOrigin: env.PUBLIC_ORIGIN,
    // `FLAGS_OVERRIDE` exists only in development (T01), so its presence is the
    // Worker's one reliable "this is a local run" signal.
    isDevelopment: env.FLAGS_OVERRIDE !== undefined,
  },
  {
    maintenanceMode: () => env.MAINTENANCE_MODE,
    announcement: () => env.ANNOUNCEMENT,
  },
);
