import { env } from "cloudflare:workers";
import { Effect } from "effect";

import {
  ServicesLive,
  apiHandler,
  handleJobLive,
  statsOAuthConfig,
} from "./handler";
import { createMiddleware } from "./middleware-core";
import { statsCallback, statsLogin } from "./oauth";
import { isPostHogPath, proxyPostHog } from "./posthog";

/**
 * Start-mode middleware.
 *
 * This wires the real routes into `createMiddleware`; the middleware itself is
 * kept in `middleware-core` so it does not import the worker runtime.
 *
 * The vars are read per request. They live in the deployment, so a flip already
 * needs a redeploy, and reading them here keeps them out of the page render.
 */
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
