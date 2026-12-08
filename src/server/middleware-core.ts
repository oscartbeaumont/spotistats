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
  apiHandler(request: Request): Promise<Response>;
  isPostHogPath(path: string): boolean;
  proxyPostHog(request: Request): Promise<Response>;
}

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
 * - `/account/stats/login` and `/account/stats/callback` — the stats OAuth flow.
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
    // OAuth handshake and the PostHog proxy. Static assets pass through: they
    // are served before the Worker and the holding page needs none of them.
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

    if (pathname.startsWith("/api/")) {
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
