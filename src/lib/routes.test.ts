import { describe, expect, it } from "vitest";

import {
  isAppPath,
  isBarePath,
  isPublicPath,
  legacyRedirects,
  matchedRoute,
  pageNameFor,
  redirectFor,
  requiresSession,
  routeKey,
  signInPath,
} from "./routes";

describe("matching", () => {
  it("matches every static page", () => {
    for (const path of ["/", "/overview", "/signin", "/top/tracks", "/library", "/settings/data", "/terms"]) {
      expect(isAppPath(path), path).toBe(true);
    }
  });

  it("matches a dynamic page and names its pattern", () => {
    expect(matchedRoute("/library/jobs/01HX")).toBe("/library/jobs/:id");
    expect(matchedRoute("/@danalopez")).toBe("/@:username");
  });

  it("agrees with the router on case and one trailing slash", () => {
    expect(routeKey("/Settings/")).toBe("/settings");
    expect(isAppPath("/Settings")).toBe(true);
    expect(isAppPath("/TOP/ARTISTS/")).toBe(true);
    expect(isAppPath("/settings//")).toBe(false);
    expect(isAppPath("/settings/extra")).toBe(false);
  });

  it("does not let a parameter swallow another segment", () => {
    expect(matchedRoute("/@a/b")).toBeNull();
    expect(matchedRoute("/library/jobs/a/b")).toBeNull();
  });

  it("does not match an unknown path", () => {
    expect(isAppPath("/nope")).toBe(false);
    expect(matchedRoute("/login")).toBeNull();
  });
});

describe("legacy redirects", () => {
  it("maps every old address, whatever its case", () => {
    for (const [from, to] of legacyRedirects) {
      expect(redirectFor(from), from).toBe(to);
      expect(redirectFor(`${from.toUpperCase()}/`), from).toBe(to);
    }
  });

  it("leaves a current address alone", () => {
    expect(redirectFor("/library")).toBeNull();
  });

  it("moves the old story address to Rewind", () => {
    expect(redirectFor("/story")).toBe("/rewind");
    expect(redirectFor("/STORY/")).toBe("/rewind");
    expect(isAppPath("/rewind")).toBe(true);
    expect(isAppPath("/story")).toBe(false);
  });
});

describe("access", () => {
  it("marks the landing, sample overview, sign-in, policies and profiles public", () => {
    for (const path of [
      "/",
      "/overview",
      "/signin",
      "/terms",
      "/privacy",
      "/security",
      "/@name",
    ]) {
      expect(isPublicPath(path), path).toBe(true);
      expect(requiresSession(path), path).toBe(false);
    }
  });

  it("requires a session for the app pages", () => {
    for (const path of [
      "/library",
      "/top/tracks",
      "/settings",
      "/settings/connections/merge",
      "/library/jobs/x",
    ]) {
      expect(requiresSession(path), path).toBe(true);
    }
  });

  it("gives Rewind its own chrome", () => {
    expect(isBarePath("/rewind/")).toBe(true);
    expect(isBarePath("/story/")).toBe(false);
    expect(isBarePath("/")).toBe(false);
  });
});

describe("signInPath", () => {
  it("returns to a relative path", () => {
    expect(signInPath("/library/jobs/1?tab=a&b=2")).toBe(
      "/signin?return=%2Flibrary%2Fjobs%2F1%3Ftab%3Da%26b%3D2",
    );
  });

  it("refuses a protocol-relative return", () => {
    expect(signInPath("//evil.example/path")).toBe("/signin");
    expect(signInPath("https://evil.example")).toBe("/signin");
    expect(signInPath()).toBe("/signin");
  });
});

describe("pageNameFor", () => {
  it("names the screens a page view reports", () => {
    expect(pageNameFor("/")).toBe("landing");
    expect(pageNameFor("/overview")).toBe("overview");
    expect(pageNameFor("/signin")).toBe("signin");
    expect(pageNameFor("/top/artists")).toBe("top");
    expect(pageNameFor("/library/jobs/x")).toBe("job");
    expect(pageNameFor("/@name")).toBe("profile");
    expect(pageNameFor("/rewind")).toBe("rewind");
    expect(pageNameFor("/privacy")).toBe("legal");
    expect(pageNameFor("/nope")).toBe("not-found");
  });
});
