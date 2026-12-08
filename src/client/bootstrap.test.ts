import { describe, expect, it } from "vitest";

import { expiredSignInPath } from "./bootstrap";

describe("expiredSignInPath", () => {
  it("keeps the page and query so signing in returns there", () => {
    expect(expiredSignInPath("/top", "?range=6m")).toBe(
      "/signin?return=%2Ftop%3Frange%3D6m&error=relogin",
    );
  });

  it("carries the relogin notice for the overview too", () => {
    expect(expiredSignInPath("/")).toBe(
      "/signin?return=%2F&error=relogin",
    );
  });
});
