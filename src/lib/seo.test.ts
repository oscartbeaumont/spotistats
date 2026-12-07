import { describe, expect, it } from "vitest";

import { appPaths } from "./routes";
import {
  canonicalUrl,
  isContentPath,
  isNotFoundPath,
  isPublicPath,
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
