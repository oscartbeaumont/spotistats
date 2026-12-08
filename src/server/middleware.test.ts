import { beforeEach, describe, expect, it, vi } from "vitest";

import { appPaths } from "../lib/routes";
import { createMiddleware } from "./middleware-core";

const statsLogin = vi.fn(async () => new Response(null, { status: 302 }));

const statsCallback = vi.fn(async () => new Response(null, { status: 302 }));

const authHandler = vi.fn(async () => new Response(null, { status: 302 }));

const appleHandler = vi.fn(async () => new Response("{}", { status: 200 }));

const apiHandler = vi.fn(async () => new Response("{}", { status: 200 }));

const handleJobLive = vi.fn(async (): Promise<Response | null> => null);

const handleImage = vi.fn(async (): Promise<Response | null> => null);

const proxyPostHog = vi.fn(async () => new Response("posthog"));

const productionOrigin = "https://spotistats.otbeaumont.me";

/** A middleware instance; production unless a test says otherwise. */
const makeMiddleware = (
  options: { publicOrigin?: string; isDevelopment?: boolean } = {},
) =>
  createMiddleware({
    statsLogin,
    statsCallback,
    handleJobLive,
    authHandler,
    appleHandler,
    handleImage,
    apiHandler,
    isPostHogPath: () => false,
    proxyPostHog,
    publicOrigin: options.publicOrigin ?? productionOrigin,
    isDevelopment: options.isDevelopment ?? false,
  });

const middleware = makeMiddleware();

beforeEach(() => vi.clearAllMocks());

/** A middleware with the one var it reads from the Worker environment. */
const withMaintenance = (mode: string) =>
  createMiddleware(
    {
      statsLogin,
      statsCallback,
      handleJobLive,
      authHandler,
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
      statsLogin,
      statsCallback,
      handleJobLive,
      authHandler,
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

  const event = {
    request: new Request(`${productionOrigin}${path}`, {
      method: options.method ?? "GET",
      headers,
    }),
  };

  return instance(event, next).then((response) => ({ response, next }));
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

    const page = await call("/account", { method: "POST" });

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
      const { response } = await call(path);
      expect(response.status, path).toBe(200);
    }
  });

  // `@solidjs/router` ignores case and a single trailing slash, so these URLs
  // render a real page and must not be answered as 404s.
  it("agrees with the router on a trailing slash and case", async () => {
    for (const path of [
      "/account/",
      "/Account",
      "/ACCOUNT/",
      "/favourites/Tracks/",
      "/privacy/",
    ]) {
      const { response } = await call(path);
      expect(response.status, path).toBe(200);
    }
  });

  // The router rejects a second trailing slash, so the render swaps in the 404
  // page and the status follows.
  it("answers a doubled trailing slash as a 404", async () => {
    const { response } = await call("/account//");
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
    const { response } = await call("/account", {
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

    expect(statsLogin).not.toHaveBeenCalled();
    expect(statsCallback).not.toHaveBeenCalled();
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

    const allowed = await call("/account", {
      handler: allowListed,
      headers: { "CF-Connecting-IP": "203.0.113.7" },
    });
    expect(allowed.response.status).toBe(200);
    expect(allowed.next).toHaveBeenCalledOnce();

    const blocked = await call("/account", {
      handler: allowListed,
      headers: { "CF-Connecting-IP": "203.0.113.8" },
    });
    expect(blocked.response.status).toBe(503);
    expect(blocked.next).not.toHaveBeenCalled();

    // A request with no platform header (a direct-to-Worker call) has no
    // address to match, so it is held with everyone else.
    const anonymous = await call("/account", { handler: allowListed });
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