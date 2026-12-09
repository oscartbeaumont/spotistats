import { describe, expect, it, vi } from "vitest";

import {
  createSitemapHandler,
  renderSitemap,
  sitemapCacheControl,
  sitemapPath,
  staticSitemapPaths,
} from "./sitemap";

const origin = "https://spotistats.otbeaumont.me";

const handlerFor = (
  overrides: Partial<Parameters<typeof createSitemapHandler>[0]> = {},
) =>
  createSitemapHandler({
    origin,
    publicProfilesEnabled: async () => true,
    listPublicProfiles: async () => [],
    ...overrides,
  });

describe("renderSitemap", () => {
  it("lists every static public page", () => {
    const xml = renderSitemap(origin);

    for (const path of staticSitemapPaths) {
      expect(xml, path).toContain(`<loc>${origin}${path}</loc>`);
    }

    expect(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>')).toBe(true);
    expect(xml).toContain(
      '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    );
  });

  it("adds a published profile with its own last modified date", () => {
    const xml = renderSitemap(origin, [
      { username: "danalopez", updatedAt: Date.UTC(2026, 11, 9) },
    ]);

    expect(xml).toContain(`<loc>${origin}/@danalopez</loc>`);
    expect(xml).toContain("<lastmod>2026-12-09</lastmod>");
  });

  it("escapes a username so the XML stays well formed", () => {
    const xml = renderSitemap(origin, [
      { username: "a&b<c", updatedAt: Date.UTC(2026, 0, 1) },
    ]);

    expect(xml).toContain("@a%26b%3Cc");
    expect(xml).not.toContain("a&b<c");
  });
});

describe("createSitemapHandler", () => {
  it("ignores every other path", async () => {
    const handler = handlerFor();

    expect(await handler(new Request(`${origin}/robots.txt`))).toBeNull();
  });

  it("answers with XML and a cache policy", async () => {
    const response = await handlerFor()(new Request(`${origin}${sitemapPath}`));

    expect(response?.status).toBe(200);
    expect(response?.headers.get("content-type")).toContain("application/xml");
    expect(response?.headers.get("cache-control")).toBe(sitemapCacheControl);
    expect(await response?.text()).toContain("<urlset");
  });

  it("skips the profile lookup while the feature is off", async () => {
    const listPublicProfiles = vi.fn(async () => [
      { username: "danalopez", updatedAt: 1 },
    ]);

    const response = await handlerFor({
      publicProfilesEnabled: async () => false,
      listPublicProfiles,
    })(new Request(`${origin}${sitemapPath}`));

    expect(listPublicProfiles).not.toHaveBeenCalled();
    expect(await response?.text()).not.toContain("@danalopez");
  });

  it("still serves the static pages when the profile query fails", async () => {
    const response = await handlerFor({
      listPublicProfiles: async () => {
        throw new Error("database unavailable");
      },
    })(new Request(`${origin}${sitemapPath}`));

    expect(response?.status).toBe(200);
    expect(await response?.text()).toContain(`<loc>${origin}/privacy</loc>`);
  });

  it("answers HEAD without a body and refuses other methods", async () => {
    const head = await handlerFor()(
      new Request(`${origin}${sitemapPath}`, { method: "HEAD" }),
    );

    expect(head?.status).toBe(200);
    expect(await head?.text()).toBe("");

    const post = await handlerFor()(
      new Request(`${origin}${sitemapPath}`, { method: "POST" }),
    );

    expect(post?.status).toBe(405);
    expect(post?.headers.get("allow")).toBe("GET, HEAD");
  });
});