import { beforeEach, describe, expect, it, vi } from "vitest";

import { appPaths } from "../lib/routes";
import { createMiddleware } from "./middleware-core";

const statsLogin = vi.fn(async () => new Response(null, { status: 302 }));

const statsCallback = vi.fn(async () => new Response(null, { status: 302 }));

const apiHandler = vi.fn(async () => new Response("{}", { status: 200 }));

const proxyPostHog = vi.fn(async () => new Response("posthog"));

const middleware = createMiddleware({
  statsLogin,
  statsCallback,
  apiHandler,
  isPostHogPath: () => false,
  proxyPostHog,
});

/** A middleware with the one var it reads from the Worker environment. */
const withMaintenance = (mode: string) =>
  createMiddleware(
    {
      statsLogin,
      statsCallback,
      apiHandler,
      isPostHogPath: () => false,
      proxyPostHog,
    },
    { maintenanceMode: () => mode },
  );

/** A middleware that publishes `announcement` as the banner text. */
const withAnnouncement = (announcement: string | undefined) =>
  createMiddleware(
    {
      statsLogin,
      statsCallback,
      apiHandler,
      isPostHogPath: () => false,
      proxyPostHog,
    },
    { announcement: () => announcement },
  );

const renderedBody = '<!doctype html><main><h1>NOT FOUND</h1></main>';

const html = (status = 200) =>
  new Response(renderedBody, {
    status,
    headers: { "content-type": "text/html; charset=utf-8" },
  });

const call = (
  path: string,
  options: {
    method?: string;
    next?: () => Promise<Response>;
    /** Headers the platform would put on the request, such as the client IP. */
    headers?: Record<string, string>;
    handler?: ReturnType<typeof createMiddleware>;
  } = {},
) => {
  const next = vi.fn(options.next ?? (async () => html()));

  const event = {
    request: new Request(`https://spotistats.otbeaumont.me${path}`, {
      method: options.method ?? "GET",
      headers: options.headers,
    }),
  };

  const handler = options.handler ?? middleware;

  return handler(event, next).then((response) => ({ response, next }));
};

// The route mocks are shared by every case, so each one starts from zero and
// the assertions about what a held request did not reach stay honest.
beforeEach(() => vi.clearAllMocks());

const expectSecurityHeaders = (headers: Headers) => {
  expect(headers.get("X-Content-Type-Options")).toBe("nosniff");
  expect(headers.get("Referrer-Policy")).toBe("strict-origin-when-cross-origin");
  expect(headers.get("X-Frame-Options")).toBe("DENY");
};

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
    for (const path of ["/account/stats/login", "/account/stats/callback"]) {
      const { response } = await call(path, { handler: held });
      expect(response.status, path).toBe(503);
    }

    expect(statsLogin).not.toHaveBeenCalled();
    expect(statsCallback).not.toHaveBeenCalled();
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