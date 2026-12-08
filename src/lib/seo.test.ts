import { describe, expect, it } from "vitest";

import { appPaths } from "./routes";
import {
  canonicalUrl,
  isContentPath,
  isNotFoundPath,
  isPublicPath,
  ogCardVersion,
  profileImage,
  profileImageAlt,
  profileImagePath,
  siteImage,
  siteUrl,
  titleForPath,
} from "./seo";

describe("public route helpers", () => {
  it("treats the sign-in screen and the policy pages as public", () => {
    expect(isPublicPath("/")).toBe(true);
    expect(isPublicPath("/login")).toBe(true);
    expect(isPublicPath("/privacy")).toBe(true);
    expect(isPublicPath("/security")).toBe(true);
  });

  it("recognises paths with no route", () => {
    expect(isNotFoundPath("/this-page-does-not-exist")).toBe(true);
    expect(isNotFoundPath("/favourites/albums")).toBe(false);
    expect(isNotFoundPath("/")).toBe(false);
  });

  it("knows every path the router serves", () => {
    for (const path of appPaths) expect(isNotFoundPath(path)).toBe(false);
  });

  // @solidjs/router matches case-insensitively and tolerates one trailing
  // slash, so these URLs render a real page. A second slash names no route.
  it("agrees with the router on case and trailing slashes", () => {
    expect(isNotFoundPath("/account/")).toBe(false);
    expect(isNotFoundPath("/Account")).toBe(false);
    expect(isNotFoundPath("/ACCOUNT/")).toBe(false);
    expect(isNotFoundPath("/favourites/Tracks/")).toBe(false);
    expect(isNotFoundPath("/account//")).toBe(true);
    expect(isNotFoundPath("//")).toBe(true);
    expect(isNotFoundPath("/account/extra")).toBe(true);
  });

  it("treats case and slash variants of the public pages as public", () => {
    expect(isPublicPath("/Privacy")).toBe(true);
    expect(isPublicPath("/privacy/")).toBe(true);
    expect(isContentPath("/SECURITY/")).toBe(true);
  });

  // The 404 page gets robots=noindex because it is not a public page.
  it("keeps unknown paths out of the indexable set", () => {
    expect(isPublicPath("/does-not-exist")).toBe(false);
    expect(isPublicPath("/Account")).toBe(false);
  });

  it("keeps the authenticated app private", () => {
    expect(isPublicPath("/account")).toBe(false);
    expect(isPublicPath("/export")).toBe(false);
    expect(isPublicPath("/favourites/tracks")).toBe(false);
  });

  it("only gives the policy pages their own canonical URL", () => {
    expect(isContentPath("/privacy")).toBe(true);
    expect(isContentPath("/security")).toBe(true);
    expect(isContentPath("/")).toBe(false);
    expect(isContentPath("/login")).toBe(false);
  });

  it("titles the policy pages distinctly", () => {
    expect(titleForPath("/privacy")).toContain("Privacy");
    expect(titleForPath("/security")).toContain("Security");
    expect(titleForPath("/")).toBe(titleForPath("/login"));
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
