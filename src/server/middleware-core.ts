/**
 * Start-mode middleware, composed from the routes it serves.
 *
 * The routes are passed in so the middleware can be exercised without importing
 * the worker runtime, which reads the Cloudflare bindings.
 */

import { announcementPath } from "../lib/announcement";
import {
  isSignInPath,
  redirectFor,
  requiresSession,
  signInPath,
} from "../lib/routes";
import { isNotFoundPath } from "../lib/seo";
import { parseAuthPath } from "./auth/routes";
import {
  isAssetRequest,
  maintenanceAllows,
  maintenanceApiResponse,
  maintenancePageResponse,
  parseMaintenanceMode,
} from "./maintenance";

/**
 * The page render's session, opaque to the middleware: it only needs to know
 * whether one exists, while the render parses the value with the contract's
 * schema. Keeping it an `object` stops this module from depending on the
 * client's shape.
 */
export type PageSession = object;

/**
 * A public profile page's answer, resolved before the HTML is written.
 *
 * The view is opaque here for the same reason the page session is: the
 * middleware only routes it, while the render decodes it with the contract's
 * schema. A miss still renders the app (the 404 page) and is restamped with a
 * 404, so a private and an unknown name are the same response.
 */
export type PublicProfilePage =
  | { readonly _tag: "view"; readonly view: object; readonly cacheControl: string }
  | { readonly _tag: "redirect"; readonly location: string; readonly cacheControl: string }
  | { readonly _tag: "miss"; readonly cacheControl: string };

/** The slice of the request event this middleware reads. */
export interface MiddlewareEvent {
  readonly request: Request;
  /**
   * The start-mode request bag. The middleware writes the session and public
   * profile snapshots here so the page render can read them without a second
   * database call.
   */
  readonly locals?: {
    session?: PageSession | null;
    profile?: object | null;
  };
}

/** The handlers the middleware dispatches to, in route order. */
export interface MiddlewareRoutes {
  /**
   * The job WebSocket upgrade, which has to reach a Durable Object before the
   * `HttpApi` sees it. Returns null for every other path.
   */
  handleJobLive(request: Request): Promise<Response | null>;
  /**
   * `GET /api/now-playing` (T29). Optional like the Apple bridge: a worker
   * without the route still serves every page, and the overview's card simply
   * stays hidden.
   */
  handleNowPlaying?(request: Request): Promise<Response | null>;
  /** `/api/auth/*`: the generic OAuth start and callback routes (T11). */
  authHandler(request: Request): Promise<Response>;
  /**
   * `/api/admin/*`: the cutover's `ADMIN_TOKEN` routes (T37). They run before
   * the maintenance switch on purpose: MIGRATION.md runs the migration while
   * the site is held, and the handler authenticates every request itself.
   */
  adminHandler(request: Request): Promise<Response>;
  /**
   * The Apple Music bridge (T15): `/api/apple/developer-token` and
   * `/api/connections/apple-music/music-token`. Raw handlers like the OAuth
   * routes, because the MusicKit step is a browser flow with its own statuses.
   */
  appleHandler(request: Request): Promise<Response>;
  apiHandler(request: Request): Promise<Response>;
  /**
   * The backup upload and download (T21). They carry a multipart body and an
   * R2 object stream, neither of which fits the JSON API, so they are checked
   * before the `HttpApi` sees the path. Returns null for every other request.
   */
  handleBackupRoute?(request: Request): Promise<Response | null>;
  /**
   * `GET /api/stats/export.json|csv`: the history download streams page by
   * page instead of buffering the whole export. Returns null for every other
   * request, so the `HttpApi` keeps the paths' other methods.
   */
  handleHistoryExport?(request: Request): Promise<Response | null>;
  /**
   * The share cards (`/og.png`, `/@name/og.png`, `/api/me/card.png`). They
   * are owned here rather than by the page render or the `HttpApi`, because
   * they answer with a PNG and their own long-lived cache headers.
   */
  handleImage(request: Request): Promise<Response | null>;
  isPostHogPath(path: string): boolean;
  proxyPostHog(request: Request): Promise<Response>;
  /**
   * The session behind the request, or `null`. The page render needs it before
   * the HTML is written so `/` can server-render the landing page or the
   * overview, and a protected page can redirect without a flash.
   *
   * A rejected promise means the lookup itself failed (the database or the
   * flags service); that is not the same as "signed out" and must not send a
   * signed-in visitor to the sign-in screen.
   */
  resolveSession?(request: Request): Promise<PageSession | null>;
  /**
   * `GET /@name`: the public page's data, a redirect, or a miss, resolved
   * before the render so the HTML and its meta tags are right on the first
   * byte. Returns null for every other path.
   */
  resolvePublicProfile?(request: Request): Promise<PublicProfilePage | null>;
  /**
   * Development only: signs a throwaway account in so CDP scenarios can review
   * the signed-in screens. Absent in production, and the route is never
   * matched there.
   */
  devSession?(request: Request): Promise<Response | null>;
  /**
   * `GET /sitemap.xml`: the public pages plus every published profile.
   * Optional so a worker or test without the profile lookup still serves
   * every page.
   */
  handleSitemap?(request: Request): Promise<Response | null>;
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
 * The emergency page for a failed session lookup.
 *
 * It is deliberately plain HTML: the failure may be the database, so the
 * page must not depend on the app, its JavaScript or a second binding read.
 * It answers 503 rather than redirecting: a signed-in visitor is still signed
 * in, and the sign-in screen would be a lie.
 */
const sessionLookupFailedPage = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
    <meta name="robots" content="noindex" />
    <title>Spotistats is unavailable</title>
    <style>
      :root { color-scheme: light; }
      body {
        margin: 0;
        min-height: 100vh;
        display: grid;
        place-items: center;
        background: #f4f1ea;
        color: #121212;
        font-family: "Schibsted Grotesk", system-ui, sans-serif;
        padding: 1rem;
      }
      main { max-width: 34rem; }
      .eyebrow {
        margin: 0 0 0.75rem;
        font-size: 0.7rem;
        font-weight: 700;
        letter-spacing: 0.18em;
        text-transform: uppercase;
        color: #6f6a61;
      }
      h1 {
        margin: 0 0 1rem;
        font-size: clamp(2rem, 6vw, 3.25rem);
        line-height: 1.05;
        letter-spacing: -0.035em;
      }
      p { margin: 0 0 0.75rem; font-size: 0.95rem; line-height: 1.6; color: #6f6a61; }
      a { color: #121212; }
      a:focus-visible { outline: 2px solid #2f4bff; outline-offset: 2px; }
    </style>
  </head>
  <body>
    <main>
      <p class="eyebrow">Temporarily unavailable</p>
      <h1>We could not load your account.</h1>
      <p>
        Something behind Spotistats did not answer. You are still signed in, and
        nothing has changed.
      </p>
      <p>Try again in a moment.</p>
      <p><a href="/">Reload Spotistats</a></p>
    </main>
  </body>
</html>`;

function sessionLookupFailedResponse(): Response {
  return new Response(sessionLookupFailedPage, {
    status: 503,
    headers: {
      "Cache-Control": "no-store",
      "Content-Type": "text/html; charset=utf-8",
      "Retry-After": "30",
    },
  });
}

/**
 * A public profile whose lookup failed is an outage, not a missing name. It
 * must not render the 404 page: that would say the name does not exist, and a
 * private profile is deliberately indistinguishable from an unknown one.
 */
const publicProfileFailedPage = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
    <meta name="robots" content="noindex" />
    <title>Spotistats is unavailable</title>
    <style>
      :root { color-scheme: light; }
      body {
        margin: 0;
        min-height: 100vh;
        display: grid;
        place-items: center;
        background: #f4f1ea;
        color: #121212;
        font-family: "Schibsted Grotesk", system-ui, sans-serif;
        padding: 1rem;
      }
      main { max-width: 34rem; }
      .eyebrow {
        margin: 0 0 0.75rem;
        font-size: 0.7rem;
        font-weight: 700;
        letter-spacing: 0.18em;
        text-transform: uppercase;
        color: #6f6a61;
      }
      h1 {
        margin: 0 0 1rem;
        font-size: clamp(2rem, 6vw, 3.25rem);
        line-height: 1.05;
        letter-spacing: -0.035em;
      }
      p { margin: 0 0 0.75rem; font-size: 0.95rem; line-height: 1.6; color: #6f6a61; }
      a { color: #121212; }
      a:focus-visible { outline: 2px solid #2f4bff; outline-offset: 2px; }
    </style>
  </head>
  <body>
    <main>
      <p class="eyebrow">Temporarily unavailable</p>
      <h1>We could not load this page.</h1>
      <p>Something behind Spotistats did not answer. Nothing has changed; try again in a moment.</p>
      <p><a href="/">Reload Spotistats</a></p>
    </main>
  </body>
</html>`;

function publicProfileFailedResponse(): Response {
  return new Response(publicProfileFailedPage, {
    status: 503,
    headers: {
      "Cache-Control": "no-store",
      "Content-Type": "text/html; charset=utf-8",
      "Retry-After": "30",
    },
  });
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
 * - `/account/stats/login` — a 301 to `/signin`, for the old flow's bookmarks.
 * - `/api/auth/*` and `/account/stats/callback` — the generic OAuth start and
 *   callback routes. The latter is Spotify's registered redirect URI, kept at
 *   its pre-rebuild path so existing users' sign-in does not need a dashboard
 *   change.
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

    // The migration's admin routes come before the maintenance switch: the
    // cutover runs while the site is held, and their bearer token is the only
    // credential they accept (MIGRATION.md steps 10 to 12).
    if (pathname === "/api/admin" || pathname.startsWith("/api/admin/")) {
      const response = await routes.adminHandler(request);

      setHeader(response, "Cache-Control", "no-store");

      return withSecurityHeaders(response);
    }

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

    // The sitemap is generated rather than a static file so a published
    // profile is discoverable without a deploy. It sits after the maintenance
    // switch, which already lets `/sitemap.xml` through during a cutover.
    const sitemap = routes.handleSitemap ? await routes.handleSitemap(request) : null;

    if (sitemap !== null) return withSecurityHeaders(sitemap);

    if (pathname === announcementPath) {
      const response = announcementResponse(options.announcement?.());

      return withSecurityHeaders(response);
    }

    // Development-only sign-in for the QA scenarios. It comes before the CSRF
    // check because a CDP request context sends no Origin, and it is absent
    // from production because the route only exists when `devSession` is
    // provided in development.
    if (routes.isDevelopment && routes.devSession) {
      const dev = await routes.devSession(request);

      if (dev !== null) return withSecurityHeaders(dev);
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

    // The pre-rebuild stats flow owned this address; it is retired with
    // `oauth.ts`, so an old link lands on the only sign-in screen there is.
    if (pathname === "/account/stats/login") {
      return request.method === "GET"
        ? withSecurityHeaders(
            new Response(null, {
              status: 301,
              headers: {
                location: "/signin",
                "cache-control": "public, max-age=3600",
              },
            }),
          )
        : withSecurityHeaders(
            new Response("Method Not Allowed", { status: 405 }),
          );
    }

    // The generic OAuth routes answer with redirects and `Set-Cookie`, so
    // they sit before the JSON API. The CSRF check above already exempts the
    // cross-site form post Apple sends to a callback.
    //
    // Spotify's registered redirect URI is the pre-rebuild
    // `/account/stats/callback`, so the dispatch parses the path instead of
    // matching only the `/api/auth/` prefix. Without that the callback would
    // fall through to the account page's 301 and the handshake would never
    // finish.
    const authRoute = parseAuthPath(pathname);
    const legacyCallback =
      authRoute !== null && !pathname.startsWith("/api/auth/");

    if (pathname.startsWith("/api/auth/") || legacyCallback) {
      // Only Apple posts a cross-site form; the legacy Spotify path is always
      // the provider's GET redirect, so another method is a mistake.
      if (legacyCallback && request.method !== "GET") {
        return withSecurityHeaders(
          new Response("Method Not Allowed", {
            status: 405,
            headers: { allow: "GET" },
          }),
        );
      }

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
      const backup = (await routes.handleBackupRoute?.(request)) ?? null;

      if (backup !== null) {
        // The handler owns the policy: a download is never cached, and the
        // upload answer is a short-lived receipt rather than a listable object.
        if (!backup.headers.has("cache-control")) {
          setHeader(backup, "Cache-Control", "no-store");
        }

        return withSecurityHeaders(backup);
      }

      const exported = (await routes.handleHistoryExport?.(request)) ?? null;

      if (exported !== null) {
        // The handler owns the policy (a private download with its own
        // filename); only a missing one gets the shared no-store default.
        if (!exported.headers.has("cache-control")) {
          setHeader(exported, "Cache-Control", "no-store");
        }

        return withSecurityHeaders(exported);
      }

      const nowPlaying = routes.handleNowPlaying
        ? await routes.handleNowPlaying(request)
        : null;

      if (nowPlaying !== null) {
        setHeader(nowPlaying, "Cache-Control", "no-store");

        return withSecurityHeaders(nowPlaying);
      }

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

    // The old addresses are real 301s so a search result or a bookmark keeps
    // its ranking (ARCHITECTURE §13). The query string is carried across.
    const redirect = redirectFor(pathname);

    if (redirect !== null) {
      const target = new URL(
        `${redirect}${new URL(request.url, "http://localhost").search}`,
        request.url,
      );

      return withSecurityHeaders(
        new Response(null, {
          status: 301,
          headers: {
            location: `${target.pathname}${target.search}`,
            "cache-control": "public, max-age=3600",
          },
        }),
      );
    }

    // The public profile is resolved before the session so an anonymous visit
    // pays one lookup, and so a redirect never waits on a cookie it does not
    // use. A failed lookup is an outage, not a missing name, so it must not
    // become the 404 page.
    let publicProfile: PublicProfilePage | null = null;

    if (routes.resolvePublicProfile !== undefined) {
      try {
        publicProfile = await routes.resolvePublicProfile(request);
      } catch (cause) {
        console.error("Public profile lookup failed", cause);

        return withSecurityHeaders(publicProfileFailedResponse());
      }
    }

    if (publicProfile?._tag === "redirect") {
      return withSecurityHeaders(
        new Response(null, {
          status: 301,
          headers: {
            location: publicProfile.location,
            "cache-control": publicProfile.cacheControl,
          },
        }),
      );
    }

    // The render reads the view instead of asking the database again, and a
    // miss is a null view: the page then draws the same 404 as an unknown URL.
    if (publicProfile !== null && event.locals !== undefined) {
      event.locals["profile"] =
        publicProfile._tag === "view" ? publicProfile.view : null;
    }

    // One session read per page request: the HTML and the embedded snapshot
    // must agree, and a second read could see a different answer. A failed
    // lookup is an outage, not a sign-out: it gets the emergency page instead
    // of the sign-in redirect.
    let session: PageSession | null;

    try {
      session = (await routes.resolveSession?.(request)) ?? null;
    } catch {
      return withSecurityHeaders(sessionLookupFailedResponse());
    }

    if (event.locals !== undefined) event.locals["session"] = session;

    if (session === null && requiresSession(pathname)) {
      return withSecurityHeaders(
        new Response(null, {
          status: 302,
          headers: {
            location: signInPath(`${pathname}${new URL(request.url, "http://localhost").search}`),
            "cache-control": "no-store",
          },
        }),
      );
    }

    if (session !== null && isSignInPath(pathname)) {
      return withSecurityHeaders(
        new Response(null, {
          status: 302,
          headers: { location: "/", "cache-control": "no-store" },
        }),
      );
    }

    const rendered = await next();

    // The render answers 200 for every page, including the 404 the layout
    // swaps in for an unknown URL. Rebuild only that case with a 404 status:
    // the body and headers are the real page, and a rendered `Response` may
    // have immutable headers. Redirects, 304s and failures keep their status.
    // A public profile's miss renders the 404 page at 200, so it is restamped
    // with the status the lookup returned. Unknown URLs reach the same branch
    // through `isNotFoundPath`.
    const profileMiss = publicProfile?._tag === "miss";

    let response =
      rendered.status === 200 && (isNotFoundPath(pathname) || profileMiss)
        ? new Response(rendered.body, {
            status: 404,
            statusText: "Not Found",
            headers: rendered.headers,
          })
        : rendered;

    if (publicProfile !== null) {
      // The page owns its cache policy (ARCHITECTURE §11); a signed-in
      // visitor's copy embeds their session snapshot, so it must never be
      // stored by a shared cache even though the profile itself is public.
      response = new Response(response.body, {
        status: response.status,
        statusText: response.statusText,
        headers: response.headers,
      });
      setHeader(response, "Vary", "Cookie");
      setHeader(
        response,
        "Cache-Control",
        session === null ? publicProfile.cacheControl : "private, no-store",
      );
    } else if (response.status === 200) {
      // Every page's shape depends on the session cookie, and a page rendered
      // for a signed-in person carries their name and session snapshot.
      // Rebuild the response (headers may be immutable) so a shared cache is
      // told both things: vary on the cookie, and never store a signed-in
      // page.
      response = new Response(response.body, {
        status: response.status,
        statusText: response.statusText,
        headers: response.headers,
      });
      setHeader(response, "Vary", "Cookie");

      if (session !== null) {
        setHeader(response, "Cache-Control", "private, no-store");
      }
    }

    return withSecurityHeaders(response);
  };
}
