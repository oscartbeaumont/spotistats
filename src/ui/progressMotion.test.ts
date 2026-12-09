import { describe, expect, it } from "vitest";

import { shouldEaseProgress } from "./progressMotion";

describe("shouldEaseProgress", () => {
  it("paints the first value without moving", () => {
    expect(shouldEaseProgress(null, 42)).toBe(false);
  });

  it("eases a forward update", () => {
    expect(shouldEaseProgress(42, 43)).toBe(true);
  });

  it("lands a backwards jump at once", () => {
    expect(shouldEaseProgress(88, 3)).toBe(false);
  });

  it("does not move for an unchanged value", () => {
    expect(shouldEaseProgress(42, 42)).toBe(false);
  });
});
