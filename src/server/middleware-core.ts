/**
 * Start-mode middleware, composed from the routes it serves.
 *
 * The routes are passed in so the middleware can be exercised without importing
 * the worker runtime, which reads the Cloudflare bindings.
 */

import { announcementPath } from "../lib/announcement";
import { isNotFoundPath } from "../lib/seo";
import {
  isAssetRequest,
  maintenanceAllows,
  maintenanceApiResponse,
  maintenancePageResponse,
  parseMaintenanceMode,
} from "./maintenance";

/** The slice of the request event this middleware reads. */
export interface MiddlewareEvent {
  readonly request: Request;
}

/** The handlers the middleware dispatches to, in route order. */
export interface MiddlewareRoutes {
  statsLogin(request: Request): Promise<Response>;
  statsCallback(request: Request): Promise<Response>;
  /**
   * The job WebSocket upgrade, which has to reach a Durable Object before the
   * `HttpApi` sees it. Returns null for every other path.
   */
  handleJobLive(request: Request): Promise<Response | null>;
  /** `/api/auth/*`: the generic OAuth start and callback routes (T11). */
  authHandler(request: Request): Promise<Response>;
  /**
   * The Apple Music bridge (T15): `/api/apple/developer-token` and
   * `/api/connections/apple-music/music-token`. Raw handlers like the OAuth
   * routes, because the MusicKit step is a browser flow with its own statuses.
   */
  appleHandler(request: Request): Promise<Response>;
  apiHandler(request: Request): Promise<Response>;
  /**
   * The share cards (`/og.png`, `/@name/og.png`, `/api/me/card.png`). They
   * are owned here rather than by the page render or the `HttpApi`, because
   * they answer with a PNG and their own long-lived cache headers.
   */
  handleImage(request: Request): Promise<Response | null>;
  isPostHogPath(path: string): boolean;
  proxyPostHog(request: Request): Promise<Response>;
  /** The canonical origin: OAuth redirects and the CSRF check both use it. */
  publicOrigin: string;
  /** Development accepts any localhost port, because worktrees can collide. */
  isDevelopment: boolean;
}

/** Methods that change state, so a cross-site page must not send them. */
const mutatingMethods = new Set(["POST", "PUT", "PATCH", "DELETE"]);

/**
 * Apple posts its OAuth callback as a cross-site form (`form_post`), which is
 * the one mutating API request whose `Origin` is another site by design. The
 * callback still proves itself with the single-use, signed state (T11).
 */
const crossSiteCallback = /^\/api\/auth\/[^/]+\/callback\/?$/;

/** An origin is a scheme and host; `URL` rejects `null` and other junk. */
const normalizedOrigin = (value: string): string | null => {
  try {
    return new URL(value).origin;
  } catch {
    return null;
  }
};

const isLocalhostOrigin = (value: string): boolean => {
  const origin = normalizedOrigin(value);

  if (origin === null) return false;

  const url = new URL(origin);

  return (
    (url.protocol === "http:" || url.protocol === "https:") &&
    (url.hostname === "localhost" || url.hostname === "127.0.0.1")
  );
};

/**
 * Whether a mutating request comes from our own pages (ARCHITECTURE §5).
 *
 * A missing `Origin` is refused rather than allowed: every browser sends one
 * on a mutating fetch, so the only requests without one are non-browser
 * clients, which have no session cookie to protect anyway. In development any
 * localhost port is accepted, since parallel worktrees run on different ones.
 */
export const originAllowed = (
  origin: string | null,
  publicOrigin: string,
  isDevelopment: boolean,
): boolean => {
  if (origin === null) return false;

  const expected = normalizedOrigin(publicOrigin);

  if (expected !== null && normalizedOrigin(origin) === expected) return true;

  return (
    (isDevelopment || isLocalhostOrigin(publicOrigin)) &&
    isLocalhostOrigin(origin)
  );
};

/** Headers on `Response` can be immutable; never let that break a request. */
function setHeader(response: Response, name: string, value: string) {
  try {
    response.headers.set(name, value);
  } catch {
    // Immutable response headers are left as they are.
  }
}

function withSecurityHeaders(response: Response): Response {
  setHeader(response, "X-Content-Type-Options", "nosniff");
  setHeader(response, "Referrer-Policy", "strict-origin-when-cross-origin");
  setHeader(response, "X-Frame-Options", "DENY");

  return response;
}

/** Per-request inputs the middleware reads from the Worker environment. */
export interface MiddlewareOptions {
  /**
   * The raw `MAINTENANCE_MODE` var, read per request so a flipped switch needs
   * no restart and a test can change it between calls.
   */
  maintenanceMode?: () => string | undefined;
  /** The raw `ANNOUNCEMENT` var, empty when there is nothing to say. */
  announcement?: () => string | undefined;
}

/**
 * The announcement the banner reads after hydration.
 *
 * It lives here rather than in the app's API because this build predates the
 * rebuilt contract's `GET /api/config`; the redesign replaces both.
 */
function announcementResponse(value: string | undefined): Response {
  return new Response(
    JSON.stringify({ announcement: (value ?? "").trim() }),
    {
      headers: {
        "Cache-Control": "public, max-age=300",
        "Content-Type": "application/json; charset=utf-8",
      },
    },
  );
}

/**
 * Routes handled here, in order:
 * - the maintenance switch, when it is on
 * - `/announcement.json` — the rebuild banner's text.
 * - A cross-site mutating `/api/*` request — a plain 403 before anything runs.
 * - `/account/stats/login` and `/account/stats/callback` — the stats OAuth flow.
 * - `/api/auth/*` — the generic OAuth start and callback routes.
 * - `/api/apple/*` and the Apple Music token route — MusicKit's bridge (T15).
 * - `/api/*` — the Effect `HttpApi`.
 * - `/ph_ed90f8/*` — the PostHog proxy.
 * - `/assets/*` — a file the static host did not find, so a plain 404.
 *
 * Every other request falls through to the page render. A rendered 200 for a
 * URL outside `appPaths` is restamped as a 404, so the layout's 404 page is
 * never served as an indexable soft 404. Keep this list in step with the
 * routes the app expects the server to own.
 */
export function createMiddleware(
  routes: MiddlewareRoutes,
  options: MiddlewareOptions = {},
) {
  return async function middleware(
    event: MiddlewareEvent,
    next: () => Promise<Response>,
  ): Promise<Response> {
    const request = event.request;
    // Vite's preview dispatches relative URLs; production always sends an
    // absolute one. The base keeps both shapes working.
    const pathname = new URL(request.url, "http://localhost").pathname;

    // The switch comes first so a cutover holds every route, including the
    // OAuth handshake, the PostHog proxy and the API. Static assets pass
    // through: they are served before the Worker and the holding page needs
    // none of them.
    const maintenance = parseMaintenanceMode(options.maintenanceMode?.());

    if (
      maintenance.active &&
      !isAssetRequest(pathname) &&
      !maintenanceAllows(maintenance, request.headers.get("CF-Connecting-IP"))
    ) {
      const held = pathname.startsWith("/api/")
        ? maintenanceApiResponse()
        : maintenancePageResponse();

      return withSecurityHeaders(held);
    }

    if (pathname === announcementPath) {
      const response = announcementResponse(options.announcement?.());

      return withSecurityHeaders(response);
    }

    // The share cards come before the CSRF and API branches: one of them is
    // under `/api/`, and all three answer GET/HEAD with their own cache
    // headers. A path this handler does not own falls through untouched.
    const image = await routes.handleImage(request);

    if (image !== null) return withSecurityHeaders(image);

    // CSRF: `SameSite=Lax` already keeps the cookie off cross-site POSTs, and
    // this makes the rule explicit for every mutating API call. Checking the
    // method and path first keeps reads and the OAuth callback out of it.
    if (
      pathname.startsWith("/api/") &&
      mutatingMethods.has(request.method.toUpperCase()) &&
      !crossSiteCallback.test(pathname) &&
      !originAllowed(
        request.headers.get("origin"),
        routes.publicOrigin,
        routes.isDevelopment,
      )
    ) {
      return withSecurityHeaders(
        new Response("Forbidden", {
          status: 403,
          headers: { "cache-control": "no-store" },
        }),
      );
    }

    if (pathname === "/account/stats/login") {
      return request.method === "GET"
        ? withSecurityHeaders(await routes.statsLogin(request))
        : withSecurityHeaders(new Response("Method Not Allowed", { status: 405 }));
    }

    if (pathname === "/account/stats/callback") {
      if (request.method !== "GET") {
        return withSecurityHeaders(new Response("Method Not Allowed", { status: 405 }));
      }

      const response = await routes.statsCallback(request);

      return withSecurityHeaders(response);
    }

    // The generic OAuth routes answer with redirects and `Set-Cookie`, so
    // they sit before the JSON API. The CSRF check above already exempts the
    // cross-site form post Apple sends to a callback.
    if (pathname.startsWith("/api/auth/")) {
      const response = await routes.authHandler(request);
      setHeader(response, "Cache-Control", "no-store");

      return withSecurityHeaders(response);
    }

    // The Apple Music bridge is a browser flow like OAuth: it answers with JSON
    // and its own statuses rather than the shared contract's typed errors.
    if (
      pathname.startsWith("/api/apple/") ||
      pathname === "/api/connections/apple-music/music-token"
    ) {
      const response = await routes.appleHandler(request);

      // The handler owns the policy: a connection token is never cached, and
      // the developer token gets a short private cache (T15).
      if (!response.headers.has("cache-control")) {
        setHeader(response, "Cache-Control", "no-store");
      }

      return withSecurityHeaders(response);
    }

    if (pathname.startsWith("/api/")) {
      const live = await routes.handleJobLive(request);

      if (live !== null) {
        // A 101 carries the WebSocket and has no cacheable body.
        if (live.status !== 101) setHeader(live, "Cache-Control", "no-store");

        return withSecurityHeaders(live);
      }

      const response = await routes.apiHandler(request);
      setHeader(response, "Cache-Control", "no-store");

      return withSecurityHeaders(response);
    }

    if (routes.isPostHogPath(pathname)) return routes.proxyPostHog(request);

    // Static assets are served before the Worker, so a `/assets/*` request that
    // reaches this point names a file that does not exist. Falling through to the
    // page render answered 200 with HTML: PostHog read `index.html` as a source
    // map, and a missing script looked like a successful download.
    if (pathname.startsWith("/assets/")) {
      return withSecurityHeaders(new Response("Not Found", { status: 404 }));
    }

    const rendered = await next();

    // The render answers 200 for every page, including the 404 the layout
    // swaps in for an unknown URL. Rebuild only that case with a 404 status:
    // the body and headers are the real page, and a rendered `Response` may
    // have immutable headers. Redirects, 304s and failures keep their status.
    const response =
      rendered.status === 200 && isNotFoundPath(pathname)
        ? new Response(rendered.body, {
            status: 404,
            statusText: "Not Found",
            headers: rendered.headers,
          })
        : rendered;

    return withSecurityHeaders(response);
  };
}
