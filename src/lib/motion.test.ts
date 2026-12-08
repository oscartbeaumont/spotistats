import { afterEach, describe, expect, it, vi } from "vitest";

import { animate } from "motion";

vi.mock("motion", () => ({
  animate: vi.fn(
    (
      _from: number,
      to: number,
      options: { onUpdate?: (value: number) => void },
    ) => {
      options.onUpdate?.(to);

      return { stop: vi.fn() };
    },
  ),
}));

import {
  motionTokens,
  prefersReducedMotion,
  scrollBehavior,
  stagger,
  staggerStyle,
  tween,
} from "./motion";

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

afterEach(() => {
  vi.unstubAllGlobals();
  vi.mocked(animate).mockClear();
});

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

describe("stagger", () => {
  it("starts the first item at once", () => {
    expect(stagger(0)).toBe(0);
  });

  it("steps by the stagger token", () => {
    expect(stagger(3)).toBe(3 * motionTokens.stagger);
  });

  it("never goes backwards for a negative or fractional index", () => {
    expect(stagger(-2)).toBe(0);
    expect(stagger(2.9)).toBe(2 * motionTokens.stagger);
  });

  it("gives an .enter element its index as --i", () => {
    expect(staggerStyle(4)).toEqual({ "--i": 4 });
  });
});

describe("tween", () => {
  it("jumps straight to the target on the server", () => {
    const seen: number[] = [];
    tween(0, 80, (value) => seen.push(value));

    expect(seen).toEqual([80]);
    expect(animate).not.toHaveBeenCalled();
  });

  it("jumps straight to the target when reduced motion is on", () => {
    stubMatchMedia(true);
    const seen: number[] = [];
    const cancel = tween(10, 90, (value) => seen.push(value));

    expect(seen).toEqual([90]);
    expect(animate).not.toHaveBeenCalled();
    expect(() => cancel()).not.toThrow();
  });

  it("hands the animation to Motion when motion is allowed", () => {
    stubMatchMedia(false);
    const seen: number[] = [];
    tween(0, 50, (value) => seen.push(value), 300);

    expect(animate).toHaveBeenCalledOnce();
    expect(vi.mocked(animate).mock.calls[0]?.[0]).toBe(0);
    expect(vi.mocked(animate).mock.calls[0]?.[1]).toBe(50);
    expect(vi.mocked(animate).mock.calls[0]?.[2]).toMatchObject({
      duration: 0.3,
    });
    expect(seen).toEqual([50]);
  });
});
