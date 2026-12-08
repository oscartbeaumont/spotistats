import { describe, expect, it } from "vitest";

import {
  appleConnectStage,
  appleOAuthHref,
  appleStageCopy,
} from "./appleFlow";

describe("appleConnectStage", () => {
  it("starts with Sign in with Apple", () => {
    expect(
      appleConnectStage({
        signedIn: false,
        linked: false,
        musicKitAuthorised: false,
      }),
    ).toBe("sign-in");
  });

  it("still asks for Sign in with Apple when signed in but not linked", () => {
    expect(
      appleConnectStage({
        signedIn: true,
        linked: false,
        musicKitAuthorised: false,
      }),
    ).toBe("sign-in");
  });

  it("asks for MusicKit once the identity exists", () => {
    expect(
      appleConnectStage({
        signedIn: true,
        linked: true,
        musicKitAuthorised: false,
      }),
    ).toBe("authorise");
  });

  it("is connected only after both steps", () => {
    expect(
      appleConnectStage({
        signedIn: true,
        linked: true,
        musicKitAuthorised: true,
      }),
    ).toBe("connected");
  });
});

describe("appleOAuthHref", () => {
  it("signs in when there is no account", () => {
    expect(appleOAuthHref(false, "/settings/connections", "UTC")).toBe(
      "/api/auth/apple-music/start?intent=signin&access=read&return=%2Fsettings%2Fconnections&tz=UTC",
    );
  });

  it("links to the signed-in account", () => {
    expect(appleOAuthHref(true, "/settings/connections", "UTC")).toContain(
      "intent=link",
    );
  });

  it("keeps the return path on this site", () => {
    expect(appleOAuthHref(true, "https://example.com", "UTC")).toContain(
      "return=%2F&",
    );
  });
});

describe("appleStageCopy", () => {
  it("names the action for every stage", () => {
    for (const stage of ["sign-in", "authorise", "connected"] as const) {
      const copy = appleStageCopy(stage);

      expect(copy.title.length).toBeGreaterThan(0);
      expect(copy.action.length).toBeGreaterThan(0);
    }
  });
});
