import { describe, expect, it, vi } from "vitest";

import type { PublicProfileResolution } from "../profiles";
import type { UserCard } from "./model";
import {
  createOgRoutes,
  missCacheControl,
  privateCardCacheControl,
  profileCardCacheControl,
  siteCardCacheControl,
  siteCardFallbackCacheControl,
  type OgRouteDependencies,
} from "./routes";

const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);

const card: UserCard = {
  displayName: "Dana Lopez",
  username: "danalopez",
  period: "30d",
  totals: { listens: 1734, listeningMs: 302_100_000, artists: 96, streak: 12 },
  topArtists: [{ name: "Low Season", listens: 61 }],
};

const view = (summaryVersion: string) => ({
  username: "danalopez",
  displayName: "Dana Lopez",
  avatarUrl: null,
  period: "30d" as const,
  periods: ["30d"] as const,
  totals: {
    listens: 1734,
    listeningMs: 302_100_000,
    artists: 96,
    streak: { current: 12, longest: 31 },
  },
  topArtists: [{ name: "Low Season", listens: 61, imageUrl: null }],
  topTracks: [],
  summaries: [],
  summaryVersion,
  updatedAt: 0,
});

const deps = (
  resolution: PublicProfileResolution = { _tag: "profile", view: view("abc.1") },
  me: OgRouteDependencies["meCard"] = async () => ({
    _tag: "card",
    card,
    targetingKey: "account-1",
  }),
  enabled: boolean | ((targetingKey: string) => Promise<boolean>) = true,
): OgRouteDependencies => ({
  siteVersion: "site-1",
  host: "spotistats.test",
  publicProfilesEnabled:
    typeof enabled === "function"
      ? vi.fn(enabled)
      : vi.fn(async () => enabled),
  resolvePublic: vi.fn(async () => resolution),
  meCard: me,
  renderSiteCard: vi.fn(async () => png),
  renderUserCard: vi.fn(async () => png),
});

const request = (path: string, method = "GET") =>
  new Request(`https://spotistats.test${path}`, { method });

describe("share card routes", () => {
  it("ignores every path it does not own", async () => {
    const handler = createOgRoutes(deps());

    expect(await handler(request("/"))).toBeNull();
    expect(await handler(request("/@danalopez"))).toBeNull();
    expect(await handler(request("/assets/og.png"))).toBeNull();
  });

  it("serves an unversioned site card briefly", async () => {
    const handler = createOgRoutes(deps());
    const response = await handler(request("/og.png"));

    expect(response?.status).toBe(200);
    expect(response?.headers.get("content-type")).toBe("image/png");
    expect(response?.headers.get("cache-control")).toBe(
      siteCardFallbackCacheControl,
    );
  });

  it("does not pin a stale site version for long", async () => {
    const handler = createOgRoutes(deps());
    const response = await handler(request("/og.png?v=old"));

    expect(response?.status).toBe(200);
    expect(response?.headers.get("cache-control")).toBe(
      siteCardFallbackCacheControl,
    );
  });

  it("serves the versioned site card for a year", async () => {
    const handler = createOgRoutes(deps());
    const response = await handler(request("/og.png?v=site-1"));

    expect(response?.status).toBe(200);
    expect(response?.headers.get("content-type")).toBe("image/png");
    expect(response?.headers.get("cache-control")).toBe(siteCardCacheControl);
    expect(new Uint8Array(await response!.arrayBuffer())).toEqual(png);
  });

  it("answers HEAD with the same headers and no body", async () => {
    const handler = createOgRoutes(deps());
    const response = await handler(request("/og.png?v=site-1", "HEAD"));

    expect(response?.status).toBe(200);
    expect(response?.headers.get("content-length")).toBe(String(png.byteLength));
    expect(response?.body).toBeNull();
  });

  it("rejects a mutating method on an owned path", async () => {
    const handler = createOgRoutes(deps());
    const response = await handler(request("/og.png?v=site-1", "POST"));

    expect(response?.status).toBe(405);
    expect(response?.headers.get("allow")).toBe("GET, HEAD");
  });

  it("redirects a stale profile card to the current summary version", async () => {
    const handler = createOgRoutes(deps());

    for (const path of ["/@danalopez/og.png", "/@danalopez/og.png?v=old"]) {
      const response = await handler(request(path));

      expect(response?.status).toBe(302);
      expect(response?.headers.get("location")).toBe(
        "/@danalopez/og.png?v=abc.1",
      );
    }
  });

  it("serves a profile card whose version matches", async () => {
    const handler = createOgRoutes(deps());
    const response = await handler(request("/@danalopez/og.png?v=abc.1"));

    expect(response?.status).toBe(200);
    expect(response?.headers.get("cache-control")).toBe(
      profileCardCacheControl,
    );
  });

  it("evaluates the public-profile flag for anonymous visitors", async () => {
    const dependencies = deps();
    const handler = createOgRoutes(dependencies);

    await handler(request("/@danalopez/og.png?v=abc.1"));

    expect(dependencies.publicProfilesEnabled).toHaveBeenCalledWith(
      "anonymous",
    );
  });

  it("hides a profile card while public profiles are off", async () => {
    const dependencies = deps(undefined, undefined, false);
    const handler = createOgRoutes(dependencies);
    const response = await handler(request("/@danalopez/og.png?v=abc.1"));

    expect(response?.status).toBe(404);
    expect(response?.headers.get("cache-control")).toBe(missCacheControl);
    expect(dependencies.resolvePublic).not.toHaveBeenCalled();
    expect(dependencies.renderUserCard).not.toHaveBeenCalled();
  });

  it("answers a private or unknown profile exactly like a miss", async () => {
    const handler = createOgRoutes(
      deps({ _tag: "not-found" }),
    );
    const response = await handler(request("/@danalopez/og.png?v=abc.1"));

    expect(response?.status).toBe(404);
    expect(response?.headers.get("cache-control")).toBe(missCacheControl);
    expect(await response?.text()).toBe("Not Found");
  });

  it("permanently redirects a former name to its current one", async () => {
    const handler = createOgRoutes(deps({ _tag: "redirect", to: "dana" }));
    const response = await handler(request("/@danalopez/og.png"));

    expect(response?.status).toBe(301);
    expect(response?.headers.get("location")).toBe("/@dana/og.png");
  });

  it("requires a session for the signed-in card", async () => {
    const handler = createOgRoutes(
      deps(undefined, async () => ({ _tag: "unauthorized" })),
    );
    const response = await handler(request("/api/me/card.png"));

    expect(response?.status).toBe(401);
    expect(response?.headers.get("cache-control")).toBe(privateCardCacheControl);
  });

  it("never caches the signed-in card", async () => {
    const handler = createOgRoutes(deps());
    const response = await handler(request("/api/me/card.png"));

    expect(response?.status).toBe(200);
    expect(response?.headers.get("cache-control")).toBe(privateCardCacheControl);
  });

  it("evaluates the public-profile flag for the signed-in account", async () => {
    const dependencies = deps();
    const handler = createOgRoutes(dependencies);

    await handler(request("/api/me/card.png"));

    expect(dependencies.publicProfilesEnabled).toHaveBeenCalledWith(
      "account-1",
    );
  });

  it("hides the signed-in card while public profiles are off", async () => {
    const dependencies = deps(undefined, undefined, false);
    const handler = createOgRoutes(dependencies);
    const response = await handler(request("/api/me/card.png"));

    expect(response?.status).toBe(404);
    expect(response?.headers.get("cache-control")).toBe(missCacheControl);
    expect(dependencies.renderUserCard).not.toHaveBeenCalled();
  });

  it("turns a failed lookup or render into a typed 502", async () => {
    const failing = deps();
    const lookup = vi.fn(async () => {
      throw new Error("down");
    });
    const handler = createOgRoutes({ ...failing, resolvePublic: lookup });
    const response = await handler(request("/@danalopez/og.png"));

    expect(response?.status).toBe(502);
    expect(response?.headers.get("cache-control")).toBe(missCacheControl);

    const render = createOgRoutes({
      ...deps(),
      renderSiteCard: vi.fn(async () => {
        throw new Error("wasm");
      }),
    });

    expect((await render(request("/og.png?v=site-1")))?.status).toBe(502);
  });
});
