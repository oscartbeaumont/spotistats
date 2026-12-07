import { afterEach, describe, expect, it, vi } from "vitest";

import { prefersReducedMotion, scrollBehavior } from "./motion";

const mediaQuery = (matches: boolean) => ({
  matches,
  media: "(prefers-reduced-motion: reduce)",
  onchange: null,
  addListener: () => undefined,
  removeListener: () => undefined,
  addEventListener: () => undefined,
  removeEventListener: () => undefined,
  dispatchEvent: () => false,
});

const stubMatchMedia = (matches: boolean) =>
  vi.stubGlobal("window", {
    matchMedia: (query: string) => ({ ...mediaQuery(matches), media: query }),
  });

afterEach(() => vi.unstubAllGlobals());

describe("prefersReducedMotion", () => {
  it("is true when the operating system asks for less motion", () => {
    stubMatchMedia(true);
    expect(prefersReducedMotion()).toBe(true);
  });

  it("is false when motion is allowed", () => {
    stubMatchMedia(false);
    expect(prefersReducedMotion()).toBe(false);
  });

  it("is false on the server, where there is no window", () => {
    expect(prefersReducedMotion()).toBe(false);
  });

  it("is false when the browser has no matchMedia", () => {
    vi.stubGlobal("window", {});
    expect(prefersReducedMotion()).toBe(false);
  });
});

describe("scrollBehavior", () => {
  it("scrolls smoothly when motion is allowed", () => {
    stubMatchMedia(false);
    expect(scrollBehavior()).toBe("smooth");
  });

  it("scrolls instantly when the user asks for less motion", () => {
    stubMatchMedia(true);
    expect(scrollBehavior()).toBe("auto");
  });
});
