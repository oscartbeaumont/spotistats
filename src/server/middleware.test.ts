import { beforeEach, describe, expect, it, vi } from "vitest";

import { appPaths, legacyRedirects } from "../lib/routes";
import { createMiddleware, type PublicProfilePage } from "./middleware-core";

const authHandler = vi.fn(async () => new Response(null, { status: 302 }));

const appleHandler = vi.fn(async () => new Response("{}", { status: 200 }));

const apiHandler = vi.fn(async () => new Response("{}", { status: 200 }));

const adminHandler = vi.fn(
  async () =>
    new Response("{}", {
      status: 200,
      headers: { "content-type": "application/json" },
    }),
);

const handleJobLive = vi.fn(async (): Promise<Response | null> => null);

const handleImage = vi.fn(async (): Promise<Response | null> => null);

const proxyPostHog = vi.fn(async () => new Response("posthog"));

const productionOrigin = "https://spotistats.otbeaumont.me";

/** A middleware instance; production unless a test says otherwise. */
const makeMiddleware = (
  options: {
    publicOrigin?: string;
    isDevelopment?: boolean;
    signedIn?: boolean;
    sessionFailure?: boolean;
    devSession?: (request: Request) => Promise<Response | null>;
    resolvePublicProfile?: (
      request: Request,
    ) => Promise<PublicProfilePage | null>;
    handleSitemap?: (request: Request) => Promise<Response | null>;
  } = {},
) =>
  createMiddleware({
    handleJobLive,
    authHandler,
    adminHandler,
    appleHandler,
    handleImage,
    apiHandler,
    isPostHogPath: () => false,
    proxyPostHog,
    publicOrigin: options.publicOrigin ?? productionOrigin,
    isDevelopment: options.isDevelopment ?? false,
    resolveSession: async () => {
      if (options.sessionFailure === true) throw new Error("database unavailable");

      return options.signedIn === true ? {} : null;
    },
    devSession: options.devSession,
    resolvePublicProfile: options.resolvePublicProfile,
    handleSitemap: options.handleSitemap,
  });

/** A middleware with the session resolved, so protected pages render. */
const signedInMiddleware = makeMiddleware({ signedIn: true });

/** A middleware whose public-profile lookup always answers `page`. */
const profileMiddleware = (page: PublicProfilePage) =>
  makeMiddleware({ resolvePublicProfile: async () => page });

const middleware = makeMiddleware();

beforeEach(() => vi.clearAllMocks());

/** A middleware with the one var it reads from the Worker environment. */
const withMaintenance = (mode: string) =>
  createMiddleware(
    {
      handleJobLive,
      authHandler,
      adminHandler,
      appleHandler,
      handleImage,
      apiHandler,
      isPostHogPath: () => false,
      proxyPostHog,
      publicOrigin: productionOrigin,
      isDevelopment: false,
    },
    { maintenanceMode: () => mode },
  );

/** A middleware that publishes `announcement` as the banner text. */
const withAnnouncement = (announcement: string | undefined) =>
  createMiddleware(
    {
      handleJobLive,
      authHandler,
      adminHandler,
      appleHandler,
      handleImage,
      apiHandler,
      isPostHogPath: () => false,
      proxyPostHog,
      publicOrigin: productionOrigin,
      isDevelopment: false,
    },
    { announcement: () => announcement },
  );

const renderedBody = '<!doctype html><main><h1>NOT FOUND</h1></main>';

const html = (status = 200) =>
  new Response(renderedBody, {
    status,
    headers: { "content-type": "text/html; charset=utf-8" },
  });

const callOn = (
  instance: ReturnType<typeof createMiddleware>,
  path: string,
  options: {
    method?: string;
    origin?: string;
    next?: () => Promise<Response>;
    /** Headers the platform would put on the request, such as the client IP. */
    headers?: Record<string, string>;
  } = {},
) => {
  const next = vi.fn(options.next ?? (async () => html()));
  const headers = new Headers(options.headers);

  if (options.origin !== undefined) headers.set("origin", options.origin);

  const locals = {
    session: undefined as object | null | undefined,
    profile: undefined as object | null | undefined,
  };
  const event = {
    request: new Request(`${productionOrigin}${path}`, {
      method: options.method ?? "GET",
      headers,
    }),
    locals,
  };

  return instance(event, next).then((response) => ({ response, next, locals }));
};

const call = (
  path: string,
  options: {
    method?: string;
    origin?: string;
    next?: () => Promise<Response>;
    /** Headers the platform would put on the request, such as the client IP. */
    headers?: Record<string, string>;
    /** A differently configured middleware, such as one holding the site. */
    handler?: ReturnType<typeof createMiddleware>;
  } = {},
) => callOn(options.handler ?? middleware, path, options);

const expectSecurityHeaders = (headers: Headers) => {
  expect(headers.get("X-Content-Type-Options")).toBe("nosniff");
  expect(headers.get("Referrer-Policy")).toBe("strict-origin-when-cross-origin");
  expect(headers.get("X-Frame-Options")).toBe("DENY");
};

describe("Origin check for mutating API requests", () => {
  // ARCHITECTURE §5: SameSite=Lax already keeps the cookie off cross-site
  // POSTs; the Origin check makes the rule explicit for every mutating call.
  it("allows a mutating request from the canonical origin", async () => {
    const { response, next } = await call("/api/session/logout", {
      method: "POST",
      origin: productionOrigin,
    });

    expect(response.status).toBe(200);
    expect(next).not.toHaveBeenCalled();
    expect(apiHandler).toHaveBeenCalledOnce();
    expectSecurityHeaders(response.headers);
  });

  it("refuses a foreign origin with 403 before the API runs", async () => {
    const { response } = await call("/api/session/logout", {
      method: "POST",
      origin: "https://evil.example",
    });

    expect(response.status).toBe(403);
    expect(await response.text()).toBe("Forbidden");
    expect(apiHandler).not.toHaveBeenCalled();
    expectSecurityHeaders(response.headers);
  });

  it("refuses a mutating request with no Origin header", async () => {
    const { response } = await call("/api/transfers", { method: "POST" });

    expect(response.status).toBe(403);
    expect(apiHandler).not.toHaveBeenCalled();
  });

  it("refuses an opaque 'null' origin", async () => {
    const { response } = await call("/api/account", {
      method: "DELETE",
      origin: "null",
    });

    expect(response.status).toBe(403);
    expect(apiHandler).not.toHaveBeenCalled();
  });

  it.each(["PUT", "PATCH", "DELETE"])("checks %s as well", async (method) => {
    const { response } = await call("/api/jobs/job-1", {
      method,
      origin: "https://evil.example",
    });

    expect(response.status).toBe(403);
    expect(apiHandler).not.toHaveBeenCalled();
  });

  it("leaves reads and non-API routes alone", async () => {
    const read = await call("/api/session");

    expect(read.response.status).toBe(200);
    expect(apiHandler).toHaveBeenCalledOnce();

    const page = await call("/privacy", { method: "POST" });

    expect(page.response.status).toBe(200);
  });

  // Apple posts its callback as a cross-site form, so it cannot match the
  // canonical origin. Its single-use signed state is what proves it (T11).
  it("exempts an OAuth callback", async () => {
    for (const method of ["GET", "POST"]) {
      const { response } = await call("/api/auth/apple-music/callback", {
        method,
        origin: "https://appleid.apple.com",
      });

      expect(response.status, method).toBe(302);
    }

    expect(authHandler).toHaveBeenCalledTimes(2);
    expect(apiHandler).not.toHaveBeenCalled();
  });

  it("routes the Apple Music bridge to its own handler", async () => {
    const developerToken = await call("/api/apple/developer-token");

    expect(developerToken.response.status).toBe(200);
    expect(appleHandler).toHaveBeenCalledOnce();
    expect(apiHandler).not.toHaveBeenCalled();

    const musicToken = await call(
      "/api/connections/apple-music/music-token",
      { method: "POST", origin: productionOrigin },
    );

    expect(musicToken.response.status).toBe(200);
    expect(appleHandler).toHaveBeenCalledTimes(2);
    expect(apiHandler).not.toHaveBeenCalled();
  });

  it("keeps the Apple handler's own cache policy", async () => {
    appleHandler.mockResolvedValueOnce(
      new Response("{}", {
        status: 200,
        headers: { "cache-control": "private, max-age=300" },
      }),
    );

    const { response } = await call("/api/apple/developer-token");

    expect(response.headers.get("cache-control")).toBe("private, max-age=300");
  });

  it("still refuses a cross-site Music token post", async () => {
    const { response } = await call(
      "/api/connections/apple-music/music-token",
      { method: "POST", origin: "https://evil.example" },
    );

    expect(response.status).toBe(403);
    expect(appleHandler).not.toHaveBeenCalled();
  });

  describe("in development", () => {
    const development = {
      publicOrigin: productionOrigin,
      isDevelopment: true,
    };

    it("accepts any localhost port, because worktrees pick their own", async () => {
      const instance = makeMiddleware(development);

      for (const origin of [
        "http://localhost:5306",
        "http://localhost:5307",
        "http://127.0.0.1:5307",
      ]) {
        const { response } = await callOn(instance, "/api/session/logout", {
          method: "POST",
          origin,
        });

        expect(response.status, origin).toBe(200);
      }

      expect(apiHandler).toHaveBeenCalledTimes(3);
    });

    it("still refuses another site", async () => {
      const instance = makeMiddleware(development);
      const { response } = await callOn(instance, "/api/session/logout", {
        method: "POST",
        origin: "https://evil.example",
      });

      expect(response.status).toBe(403);
    });

    it("accepts another port when the canonical origin is localhost", async () => {
      const instance = makeMiddleware({ publicOrigin: "http://localhost:5306" });
      const { response } = await callOn(instance, "/api/session/logout", {
        method: "POST",
        origin: "http://localhost:5307",
      });

      expect(response.status).toBe(200);
    });
  });

  it("refuses localhost when production runs on a real domain", async () => {
    const { response } = await call("/api/session/logout", {
      method: "POST",
      origin: "http://localhost:5306",
    });

    expect(response.status).toBe(403);
    expect(apiHandler).not.toHaveBeenCalled();
  });
});

describe("OAuth routes", () => {
  it("sends start and callback requests to the generic auth handler", async () => {
    for (const path of [
      "/api/auth/spotify/start",
      "/api/auth/apple-music/callback",
    ]) {
      const { response, next } = await call(path);

      expect(response.status, path).toBe(302);
      expect(response.headers.get("Cache-Control")).toBe("no-store");
      expect(next).not.toHaveBeenCalled();
    }

    expect(authHandler).toHaveBeenCalledTimes(2);
    expect(apiHandler).not.toHaveBeenCalled();
  });

  it("keeps an unknown /api/auth path in the auth handler, not the JSON API", async () => {
    const { response } = await call("/api/auth/tidal/start");

    expect(response.status).toBe(302);
    expect(authHandler).toHaveBeenCalledOnce();
    expect(apiHandler).not.toHaveBeenCalled();
  });
});

describe("static asset paths", () => {
  // Static assets are served before the Worker, so anything reaching the
  // middleware under `/assets/` is missing. The page render used to answer 200
  // with HTML, which PostHog then read as a source map.
  it("answers a missing asset with a plain 404 instead of the app shell", async () => {
    const { response, next } = await call("/assets/spotify-abc.js.map");
    expect(response.status).toBe(404);
    expect(response.headers.get("content-type")).toMatch(/^text\/plain/);
    expect(await response.text()).toBe("Not Found");
    expect(next).not.toHaveBeenCalled();
  });
});

describe("sitemap", () => {
  it("answers /sitemap.xml before the page render, with its own cache", async () => {
    const handleSitemap = vi.fn(async (request: Request) =>
      new URL(request.url).pathname === "/sitemap.xml"
        ? new Response('<?xml version="1.0"?><urlset />', {
            status: 200,
            headers: {
              "content-type": "application/xml; charset=utf-8",
              "cache-control": "public, max-age=3600",
            },
          })
        : null,
    );
    const { response, next } = await call("/sitemap.xml", {
      handler: makeMiddleware({ handleSitemap }),
    });

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("application/xml");
    expect(response.headers.get("cache-control")).toBe("public, max-age=3600");
    expect(next).not.toHaveBeenCalled();
    expectSecurityHeaders(response.headers);
  });

  it("falls through when the sitemap handler does not own the path", async () => {
    const { response, next } = await call("/privacy", {
      handler: makeMiddleware({ handleSitemap: async () => null }),
    });

    expect(response.status).toBe(200);
    expect(next).toHaveBeenCalledOnce();
  });
});

describe("share card images", () => {
  it("answers /og.png before the page render", async () => {
    handleImage.mockResolvedValueOnce(
      new Response("png", {
        status: 200,
        headers: { "content-type": "image/png" },
      }),
    );

    const { response, next } = await call("/og.png?v=abc");

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("image/png");
    expect(handleImage).toHaveBeenCalledOnce();
    expect(next).not.toHaveBeenCalled();
  });

  it("answers the signed-in card before the API sees it", async () => {
    handleImage.mockResolvedValueOnce(new Response("png", { status: 200 }));

    const { response } = await call("/api/me/card.png");

    expect(response.status).toBe(200);
    expect(handleImage).toHaveBeenCalledOnce();
    expect(apiHandler).not.toHaveBeenCalled();
  });
});

describe("unknown routes", () => {
  // The render answers 200 for every path, so the middleware has to restamp
  // the layout's 404 page. Without it a crawler saw a soft 404.
  it("answers an unknown URL with the rendered page, status 404", async () => {
    const { response, next } = await call("/does-not-exist");

    expect(next).toHaveBeenCalledOnce();
    expect(response.status).toBe(404);
    expect(response.statusText).toBe("Not Found");
    expect(await response.text()).toBe(renderedBody);
    expect(response.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expectSecurityHeaders(response.headers);
  });

  it("leaves every real page at 200", async () => {
    for (const path of appPaths) {
      if (path === "/signin") continue;

      const { response } = await call(path, { handler: signedInMiddleware });
      expect(response.status, path).toBe(200);
    }

    for (const path of ["/privacy", "/security", "/terms", "/signin"]) {
      const { response } = await call(path);
      expect(response.status, path).toBe(200);
    }
  });

  // `@solidjs/router` ignores case and a single trailing slash, so these URLs
  // render a real page and must not be answered as 404s.
  it("agrees with the router on a trailing slash and case", async () => {
    for (const path of [
      "/privacy/",
      "/Privacy",
      "/PRIVACY/",
      "/signin/",
    ]) {
      const { response } = await call(path);
      expect(response.status, path).toBe(200);
    }

    for (const path of ["/settings/", "/Settings", "/LIBRARY/"]) {
      const { response } = await call(path, { handler: signedInMiddleware });
      expect(response.status, path).toBe(200);
    }
  });

  // The router rejects a second trailing slash, so the render swaps in the 404
  // page and the status follows.
  it("answers a doubled trailing slash as a 404", async () => {
    const { response } = await call("/privacy//");
    expect(response.status).toBe(404);
  });

  it("passes a redirect through untouched", async () => {
    const { response } = await call("/does-not-exist", {
      next: async () =>
        new Response(null, { status: 302, headers: { location: "/login" } }),
    });

    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe("/login");
  });

  it("passes a not-modified render through untouched", async () => {
    const { response } = await call("/does-not-exist", {
      next: async () => new Response(null, { status: 304 }),
    });

    expect(response.status).toBe(304);
  });

  it("passes a failed render through untouched", async () => {
    const { response } = await call("/does-not-exist", {
      next: async () => new Response("render failed", { status: 500 }),
    });

    expect(response.status).toBe(500);
    expect(await response.text()).toBe("render failed");
    expectSecurityHeaders(response.headers);
  });

  it("does not restamp a real page whose render already carries a status", async () => {
    const { response } = await call("/privacy", {
      next: async () => new Response(null, { status: 503 }),
    });

    expect(response.status).toBe(503);
  });
});

describe("method guards", () => {
  it("rejects a non-GET login without dropping the security headers", async () => {
    const { response } = await call("/account/stats/login", { method: "POST" });
    expect(response.status).toBe(405);
    expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
  });

  it("rejects a non-GET callback without dropping the security headers", async () => {
    const { response } = await call("/account/stats/callback", { method: "POST" });
    expect(response.status).toBe(405);
    expect(response.headers.get("X-Frame-Options")).toBe("DENY");
    expect(authHandler).not.toHaveBeenCalled();
  });
});

describe("retired stats OAuth routes", () => {
  // Spotify's dashboard still has the pre-rebuild redirect URI registered, so
  // the cutover has to answer it with the generic callback. The login route is
  // only ever a bookmark now, and /signin is the one sign-in screen.
  it("301s the old login to sign-in", async () => {
    const { response, next } = await call("/account/stats/login?reason=old");

    expect(response.status).toBe(301);
    expect(response.headers.get("location")).toBe("/signin");
    expect(next).not.toHaveBeenCalled();
    expect(authHandler).not.toHaveBeenCalled();
  });

  it("dispatches Spotify's registered callback to the auth handler", async () => {
    const { response, next } = await call(
      "/account/stats/callback?code=code-1&state=state-1",
    );

    expect(response.status).toBe(302);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(authHandler).toHaveBeenCalledOnce();
    expect(next).not.toHaveBeenCalled();
    expectSecurityHeaders(response.headers);
  });
});

describe("maintenance mode", () => {
  const held = withMaintenance("on");

  it("holds every page behind a static 503 that needs no app JavaScript", async () => {
    const { response, next } = await call("/account", { handler: held });

    expect(response.status).toBe(503);
    expect(response.headers.get("Retry-After")).toBe("3600");
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(response.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(await response.text()).not.toContain("<script");
    expect(next).not.toHaveBeenCalled();
    expectSecurityHeaders(response.headers);
  });

  it("holds the OAuth routes too, so no handshake starts mid-cutover", async () => {
    for (const path of [
      "/account/stats/login",
      "/account/stats/callback",
      "/api/auth/spotify/start",
    ]) {
      const { response } = await call(path, { handler: held });
      expect(response.status, path).toBe(503);
    }

    expect(authHandler).not.toHaveBeenCalled();
  });

  it("answers every API route with the same 503 JSON", async () => {
    const { response, next } = await call("/api/account/profile", {
      handler: held,
    });

    expect(response.status).toBe(503);
    expect(response.headers.get("Retry-After")).toBe("3600");
    expect(response.headers.get("content-type")).toBe(
      "application/json; charset=utf-8",
    );
    expect(await response.json()).toMatchObject({ error: "maintenance" });
    expect(next).not.toHaveBeenCalled();
    expect(apiHandler).not.toHaveBeenCalled();
  });

  it("lets the allow-listed address through and holds every other one", async () => {
    const allowListed = withMaintenance("allow:203.0.113.7");

    const allowed = await call("/privacy", {
      handler: allowListed,
      headers: { "CF-Connecting-IP": "203.0.113.7" },
    });
    expect(allowed.response.status).toBe(200);
    expect(allowed.next).toHaveBeenCalledOnce();

    const blocked = await call("/privacy", {
      handler: allowListed,
      headers: { "CF-Connecting-IP": "203.0.113.8" },
    });
    expect(blocked.response.status).toBe(503);
    expect(blocked.next).not.toHaveBeenCalled();

    // A request with no platform header (a direct-to-Worker call) has no
    // address to match, so it is held with everyone else.
    const anonymous = await call("/privacy", { handler: allowListed });
    expect(anonymous.response.status).toBe(503);
  });

  it("lets the allow-listed address reach the API as well", async () => {
    const { response, next } = await call("/api/account/profile", {
      handler: withMaintenance("allow:203.0.113.7"),
      headers: { "CF-Connecting-IP": "203.0.113.7" },
    });

    expect(response.status).toBe(200);
    expect(apiHandler).toHaveBeenCalledOnce();
    expect(next).not.toHaveBeenCalled();
  });

  it("keeps the migration's admin routes reachable while the site is held", async () => {
    const started = await call("/api/admin/migrations/legacy", {
      method: "POST",
      handler: held,
      headers: { Authorization: "Bearer test-token" },
    });

    expect(started.response.status).toBe(200);
    expect(adminHandler).toHaveBeenCalledOnce();
    expect(apiHandler).not.toHaveBeenCalled();

    const polled = await call("/api/admin/migrations/legacy/abc", {
      handler: held,
      headers: { Authorization: "Bearer test-token" },
    });

    expect(polled.response.status).toBe(200);
    expect(adminHandler).toHaveBeenCalledTimes(2);
  });

  it("runs the admin routes before the CSRF origin check", async () => {
    // The runbook calls these with curl, which sends no Origin. The bearer
    // token is the credential, and the admin handler enforces it.
    const { response } = await call("/api/admin/migrations/legacy", {
      method: "POST",
      handler: held,
      headers: { Authorization: "Bearer test-token" },
    });

    expect(response.status).toBe(200);
    expect(adminHandler).toHaveBeenCalledOnce();
  });

  it("keeps serving static files while the site is held", async () => {
    const { response } = await call("/assets/spotify-abc.js.map", {
      handler: held,
    });

    expect(response.status).toBe(404);
  });

  it("serves the app for off, unset and unrecognised values", async () => {
    for (const mode of ["off", "", "onn"]) {
      const { response } = await call("/", { handler: withMaintenance(mode) });
      expect(response.status, mode).toBe(200);
    }
  });
});
describe("announcement", () => {
  it("publishes the trimmed var for the banner", async () => {
    const { response, next } = await call("/announcement.json", {
      handler: withAnnouncement("  Rebuild on Tuesday.  "),
    });

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe(
      "application/json; charset=utf-8",
    );
    expect(await response.json()).toEqual({
      announcement: "Rebuild on Tuesday.",
    });
    expect(next).not.toHaveBeenCalled();
  });

  it("publishes an empty announcement when the var is unset", async () => {
    for (const value of [undefined, "", "   "]) {
      const { response } = await call("/announcement.json", {
        handler: withAnnouncement(value),
      });
      expect(await response.json(), String(value)).toEqual({ announcement: "" });
    }
  });

  it("is held like every other route while the site is down", async () => {
    const { response } = await call("/announcement.json", {
      handler: withMaintenance("on"),
    });

    expect(response.status).toBe(503);
  });
});
describe("legacy redirects", () => {
  // ARCHITECTURE §13: the old addresses are real 301s so search results and
  // bookmarks land on the new page without losing their ranking.
  it("301s every old address to its new one, keeping the query", async () => {
    for (const [from, to] of legacyRedirects) {
      const { response, next } = await call(`${from}?keep=1`, {
        handler: signedInMiddleware,
      });

      expect(response.status, from).toBe(301);
      expect(response.headers.get("location"), from).toBe(`${to}?keep=1`);
      expect(next).not.toHaveBeenCalled();
    }
  });

  it("does not redirect a current page", async () => {
    const { response, next } = await call("/top/tracks", {
      handler: signedInMiddleware,
    });

    expect(response.status).toBe(200);
    expect(next).toHaveBeenCalledOnce();
  });
});

describe("session gate", () => {
  it("sends a signed-out visitor from a protected page to sign-in", async () => {
    const { response, next } = await call("/library?tab=jobs");

    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe(
      "/signin?return=%2Flibrary%3Ftab%3Djobs",
    );
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(next).not.toHaveBeenCalled();
  });

  it("lets a signed-out visitor open the landing page and a public profile", async () => {
    for (const path of ["/", "/signin", "/@danalopez", "/privacy"]) {
      const { response, next } = await call(path);

      expect(response.status, path).toBe(200);
      expect(next, path).toHaveBeenCalledOnce();
    }
  });

  it("hands the resolved session to the page render", async () => {
    const { locals } = await call("/library", { handler: signedInMiddleware });

    expect(locals["session"]).toEqual({});
  });

  it("keeps a signed-in page out of every shared cache", async () => {
    const { response } = await call("/library", { handler: signedInMiddleware });

    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(response.headers.get("vary")).toBe("Cookie");
  });

  it("leaves a signed-out public page cacheable but cookie-aware", async () => {
    const { response } = await call("/privacy");

    expect(response.headers.get("cache-control")).toBeNull();
    expect(response.headers.get("vary")).toBe("Cookie");
  });

  it("keeps the render signed out when there is no session", async () => {
    const { locals } = await call("/");

    expect(locals["session"]).toBeNull();
  });

  it("answers a failed session lookup with a 5xx page, not a sign-in redirect", async () => {
    const failed = makeMiddleware({ sessionFailure: true });
    const { response, next, locals } = await call("/library", { handler: failed });

    expect(response.status).toBe(503);
    expect(response.headers.get("location")).toBeNull();
    expect(response.headers.get("Retry-After")).toBe("30");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.text()).toMatch(/could not load your account/i);
    expect(next).not.toHaveBeenCalled();
    expect(locals["session"]).toBeUndefined();
    expectSecurityHeaders(response.headers);
  });

  it("does not send a signed-out public page to sign-in when the lookup fails", async () => {
    const failed = makeMiddleware({ sessionFailure: true });
    const { response, next } = await call("/", { handler: failed });

    expect(response.status).toBe(503);
    expect(next).not.toHaveBeenCalled();
  });

  it("sends a signed-in visitor home from the sign-in screen", async () => {
    const { response, next } = await call("/signin", {
      handler: signedInMiddleware,
    });

    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe("/");
    expect(next).not.toHaveBeenCalled();
  });
});

describe("development sign-in", () => {
  const devSession = vi.fn(async (request: Request) =>
    new URL(request.url).pathname === "/__dev/session"
      ? new Response("{}", { status: 201 })
      : null,
  );

  it("answers the dev sign-in route in development", async () => {
    const { response, next } = await call("/__dev/session", {
      handler: makeMiddleware({ isDevelopment: true, devSession }),
      method: "POST",
    });

    expect(response.status).toBe(201);
    expect(devSession).toHaveBeenCalledOnce();
    expect(next).not.toHaveBeenCalled();
  });

  it("does not exist in production", async () => {
    const { response } = await call("/__dev/session", {
      handler: makeMiddleware({ devSession }),
      method: "POST",
    });

    expect(response.status).toBe(404);
    expect(devSession).not.toHaveBeenCalled();
  });
});

describe("public profile pages", () => {
  const view = {
    username: "danalopez",
    displayName: "Dana Lopez",
    avatarUrl: null,
    period: "30d",
    totals: null,
    topArtists: null,
    topTracks: null,
    summaryVersion: "abc.1",
    updatedAt: 1,
  };

  it("renders the page with its own cache policy and the view on locals", async () => {
    const cacheControl = "public, max-age=60, s-maxage=300";
    const { response, next, locals } = await call("/@danalopez", {
      handler: profileMiddleware({
        _tag: "view",
        view,
        cacheControl,
      }),
    });

    expect(next).toHaveBeenCalledOnce();
    expect(locals["profile"]).toEqual(view);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe(cacheControl);
    expect(response.headers.get("vary")).toBe("Cookie");
    expect(await response.text()).toBe(renderedBody);
  });

  it("renders the shared 404 page for a private or unknown name", async () => {
    const { response, next, locals } = await call("/@nobody", {
      handler: profileMiddleware({ _tag: "miss", cacheControl: "no-store" }),
    });

    expect(next).toHaveBeenCalledOnce();
    expect(locals["profile"]).toBeNull();
    expect(response.status).toBe(404);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.text()).toBe(renderedBody);
  });

  it("answers a former name with a permanent redirect before the render", async () => {
    const { response, next } = await call("/@oldname", {
      handler: profileMiddleware({
        _tag: "redirect",
        location: "/@newname",
        cacheControl: "public, max-age=60",
      }),
    });

    expect(next).not.toHaveBeenCalled();
    expect(response.status).toBe(301);
    expect(response.headers.get("location")).toBe("/@newname");
    expect(response.headers.get("cache-control")).toBe("public, max-age=60");
  });

  it("never stores a signed-in visitor's copy in a shared cache", async () => {
    const { response } = await call("/@danalopez", {
      handler: makeMiddleware({
        signedIn: true,
        resolvePublicProfile: async () => ({
          _tag: "view",
          view,
          cacheControl: "public, max-age=60",
        }),
      }),
    });

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
  });

  it("answers a failed lookup with 503, not the 404 a missing name gives", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const { response, next } = await call("/@danalopez", {
      handler: makeMiddleware({
        resolvePublicProfile: async () => {
          throw new Error("user store unavailable");
        },
      }),
    });

    logged.mockRestore();

    expect(next).not.toHaveBeenCalled();
    expect(response.status).toBe(503);
    expect(response.headers.get("Retry-After")).toBe("30");

    const body = await response.text();

    expect(body).toMatch(/could not load this page/i);
    expect(body).not.toMatch(/not found/i);
  });
});

