import { describe, expect, it, vi } from "vitest";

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

const renderedBody = '<!doctype html><main><h1>NOT FOUND</h1></main>';

const html = (status = 200) =>
  new Response(renderedBody, {
    status,
    headers: { "content-type": "text/html; charset=utf-8" },
  });

const call = (
  path: string,
  options: { method?: string; next?: () => Promise<Response> } = {},
) => {
  const next = vi.fn(options.next ?? (async () => html()));

  const event = {
    request: new Request(`https://spotistats.otbeaumont.me${path}`, {
      method: options.method ?? "GET",
    }),
  };

  return middleware(event, next).then((response) => ({ response, next }));
};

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
