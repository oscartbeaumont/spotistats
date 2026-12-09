import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { appPaths } from "./routes";
import {
  canonicalUrl,
  isContentPath,
  isNotFoundPath,
  isPublicPath,
  jsonLdFor,
  ogCardVersion,
  pageSeoFor,
  profileImage,
  profileImageAlt,
  profileImagePath,
  siteDescription,
  siteImage,
  siteUrl,
  titleForPath,
} from "./seo";

describe("public route helpers", () => {
  it("treats the landing, sign-in, policies and public profiles as public", () => {
    expect(isPublicPath("/")).toBe(true);
    expect(isPublicPath("/overview")).toBe(true);
    expect(isPublicPath("/signin")).toBe(true);
    expect(isPublicPath("/privacy")).toBe(true);
    expect(isPublicPath("/security")).toBe(true);
    expect(isPublicPath("/terms")).toBe(true);
    expect(isPublicPath("/@danalopez")).toBe(true);
  });

  it("recognises paths with no route", () => {
    expect(isNotFoundPath("/this-page-does-not-exist")).toBe(true);
    expect(isNotFoundPath("/")).toBe(false);
    // Legacy addresses redirect rather than 404.
    expect(isNotFoundPath("/favourites/albums")).toBe(false);
    expect(isNotFoundPath("/login")).toBe(false);
  });

  it("knows every path the router serves", () => {
    for (const path of appPaths) expect(isNotFoundPath(path)).toBe(false);
  });

  // @solidjs/router matches case-insensitively and tolerates one trailing
  // slash, so these URLs render a real page. A second slash names no route.
  it("agrees with the router on case and trailing slashes", () => {
    expect(isNotFoundPath("/settings/")).toBe(false);
    expect(isNotFoundPath("/Settings")).toBe(false);
    expect(isNotFoundPath("/LIBRARY/")).toBe(false);
    expect(isNotFoundPath("/top/tracks/")).toBe(false);
    expect(isNotFoundPath("/settings//")).toBe(true);
    expect(isNotFoundPath("//")).toBe(true);
    expect(isNotFoundPath("/settings/extra")).toBe(true);
  });

  it("treats case and slash variants of the public pages as public", () => {
    expect(isPublicPath("/Privacy")).toBe(true);
    expect(isPublicPath("/privacy/")).toBe(true);
    expect(isPublicPath("/Overview/")).toBe(true);
    expect(isContentPath("/SECURITY/")).toBe(true);
  });

  // The 404 page gets robots=noindex because it is not a public page.
  it("keeps unknown paths out of the indexable set", () => {
    expect(isPublicPath("/does-not-exist")).toBe(false);
    expect(isPublicPath("/Account")).toBe(false);
  });

  it("keeps the authenticated app private", () => {
    expect(isPublicPath("/settings")).toBe(false);
    expect(isPublicPath("/library")).toBe(false);
    expect(isPublicPath("/top/tracks")).toBe(false);
    expect(isPublicPath("/library/jobs/abc")).toBe(false);
  });

  it("only gives the policy pages and a public profile their own canonical URL", () => {
    expect(isContentPath("/privacy")).toBe(true);
    expect(isContentPath("/security")).toBe(true);
    expect(isContentPath("/terms")).toBe(true);
    expect(isContentPath("/@danalopez")).toBe(true);
    expect(isContentPath("/")).toBe(false);
    expect(isContentPath("/overview")).toBe(false);
    expect(isContentPath("/signin")).toBe(false);
  });

  it("titles the policy pages distinctly", () => {
    expect(titleForPath("/privacy")).toContain("Privacy");
    expect(titleForPath("/security")).toContain("Security");
    expect(titleForPath("/")).not.toBe(titleForPath("/signin"));
  });
});

describe("share card images", () => {
  it("versions the site card so a year-long cache can be busted", () => {
    expect(ogCardVersion).toMatch(/^[0-9a-f]{8}$/);
    expect(siteImage).toBe(`${siteUrl}/og.png?v=${ogCardVersion}`);
  });

  it("builds a profile card URL from the summary version", () => {
    expect(profileImagePath("danalopez", "abc123.1x")).toBe(
      "/@danalopez/og.png?v=abc123.1x",
    );
    expect(profileImage("danalopez", "abc123.1x")).toBe(
      `${siteUrl}/@danalopez/og.png?v=abc123.1x`,
    );
  });

  it("encodes a name so the path stays one segment", () => {
    expect(profileImagePath("a b", "v")).toBe("/@a%20b/og.png?v=v");
  });

  it("describes the card for someone who cannot see it", () => {
    expect(profileImageAlt("Dana Lopez")).toContain("Dana Lopez");
  });
});

describe("canonical URL", () => {
  it("names the canonical host whatever host the browser is on", () => {
    expect(canonicalUrl("/")).toBe("https://spotistats.otbeaumont.me/");
    expect(canonicalUrl("/account")).toBe(
      "https://spotistats.otbeaumont.me/account",
    );
    expect(canonicalUrl("/login", "?start=1")).toBe(
      "https://spotistats.otbeaumont.me/login?start=1",
    );
  });
});


describe("page metadata", () => {
  const publicPaths = ["/", "/signin", "/privacy", "/security", "/terms"] as const;

  it("gives every public page its own title and description", () => {
    const titles = publicPaths.map((path) => pageSeoFor(path).title);
    const descriptions = publicPaths.map((path) => pageSeoFor(path).description);

    expect(new Set(titles).size).toBe(publicPaths.length);
    expect(new Set(descriptions).size).toBe(publicPaths.length);

    for (const path of publicPaths) {
      expect(pageSeoFor(path).indexable, path).toBe(true);
      expect(pageSeoFor(path).description.length, path).toBeGreaterThan(70);
    }
  });

  it("keeps the signed-in overview useful but out of the index", () => {
    const overview = pageSeoFor("/overview");

    expect(overview.indexable).toBe(false);
    expect(overview.title).not.toBe(pageSeoFor("/").title);
    expect(overview.description.length).toBeGreaterThan(70);
    expect(overview.path).toBe("/overview");
  });

  it("names the canonical path in lowercase without a trailing slash", () => {
    expect(pageSeoFor("/Privacy/").path).toBe("/privacy");
    expect(pageSeoFor("/SECURITY").path).toBe("/security");
    expect(pageSeoFor("/signin/").path).toBe("/signin");
    expect(pageSeoFor("/").path).toBe("/");
    // A dynamic page keeps its value: a username is not the router's to
    // rewrite, and the profile page publishes its own canonical URL.
    expect(pageSeoFor("/@DanaLopez").path).toBe("/@DanaLopez");
    expect(pageSeoFor("/@DanaLopez/").path).toBe("/@DanaLopez");
  });

  it("has unique copy for every route the router serves", () => {
    const titles = appPaths.map((path) => pageSeoFor(path).title);
    const descriptions = appPaths.map((path) => pageSeoFor(path).description);

    expect(new Set(titles).size).toBe(appPaths.length);
    expect(new Set(descriptions).size).toBe(appPaths.length);
    expect(titles).not.toContain(pageSeoFor("/no-such-page").title);
  });

  it("keeps the app pages and the 404 out of the index", () => {
    for (const path of ["/overview", "/library", "/top/tracks", "/settings", "/rewind"]) {
      expect(pageSeoFor(path).indexable, path).toBe(false);
    }

    const missing = pageSeoFor("/this-page-does-not-exist");

    expect(missing.indexable).toBe(false);
    expect(missing.title).toContain("not found");
    expect(missing.path).toBe("/");
    expect(missing.breadcrumbs).toEqual([]);
  });

  it("builds a breadcrumb trail back to the home page", () => {
    for (const path of ["/signin", "/privacy", "/security", "/terms"]) {
      const trail = pageSeoFor(path).breadcrumbs;

      expect(trail[0], path).toEqual({ name: "Home", path: "/" });
      expect(trail.at(-1)?.path, path).toBe(pageSeoFor(path).path);
      expect(trail.length, path).toBe(2);
    }
  });

  it("does not call a coming-soon service live", () => {
    expect(siteDescription).not.toMatch(/Apple Music|YouTube Music|Last\.fm|SoundCloud/);
    expect(pageSeoFor("/").description).toBe(siteDescription);
  });
});

describe("structured data", () => {
  it("names the site, the organisation and the web application", () => {
    const graph = JSON.stringify(jsonLdFor());

    expect(graph).toContain('"Organization"');
    expect(graph).toContain('"WebSite"');
    expect(graph).toContain('"WebApplication"');
    expect(graph).toContain('"@id":"https://spotistats.otbeaumont.me/#organization"');
    expect(graph).not.toContain('"FAQPage"');
  });

  it("never emits FAQPage now the landing has no FAQ section", () => {
    expect(JSON.stringify(jsonLdFor())).not.toContain("FAQPage");
  });

  it("emits a breadcrumb list with positions", () => {
    const doc = JSON.stringify(
      jsonLdFor({
        breadcrumbs: [
          { name: "Home", path: "/" },
          { name: "Privacy policy", path: "/privacy" },
        ],
      }),
    );

    expect(doc).toContain('"BreadcrumbList"');
    expect(doc).toContain('"position":1');
    expect(doc).toContain('"position":2');
    expect(doc).toContain('"item":"https://spotistats.otbeaumont.me/privacy"');
  });

  it("describes a public profile as a ProfilePage", () => {
    const doc = JSON.stringify(
      jsonLdFor({
        profile: {
          username: "danalopez",
          displayName: "Dana Lopez",
          description: "83.9 hours, 1,734 plays and top artists.",
          canonical: "https://spotistats.otbeaumont.me/@danalopez",
          avatarUrl: null,
          updatedAt: 1_000,
        },
      }),
    );

    expect(doc).toContain('"ProfilePage"');
    expect(doc).toContain('"alternateName":"@danalopez"');
    expect(doc).toContain('"dateModified":"1970-01-01T00:00:01.000Z"');
  });
});

/** One file from the repository's public directory, as text. */
const publicFile = (name: string): string =>
  readFileSync(new URL(`../../public/${name}`, import.meta.url), "utf8");

describe("crawler files", () => {
  it("welcomes answer engines and points robots.txt at the sitemap", () => {
    const robots = publicFile("robots.txt");

    expect(robots).toContain(`Sitemap: ${siteUrl}/sitemap.xml`);

    for (const bot of [
      "GPTBot",
      "OAI-SearchBot",
      "ClaudeBot",
      "PerplexityBot",
      "Google-Extended",
      "CCBot",
    ]) {
      expect(robots, bot).toContain(`User-agent: ${bot}`);
    }

    // The wildcard group must not disallow the public pages.
    expect(robots).not.toMatch(/User-agent: \*\nDisallow: \/\n/);
  });

  it("describes the product and its limits in llms.txt", () => {
    const llms = publicFile("llms.txt");

    expect(llms.startsWith("# Spotistats")).toBe(true);
    expect(llms).toContain(`${siteUrl}/signin`);
    expect(llms).toMatch(/coming soon/i);
    expect(llms).not.toMatch(/works across Spotify, Apple Music/);
  });
});