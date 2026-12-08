import { describe, expect, it } from "vitest";

import { deltaDirection, formatDelta } from "./deltaFormat";

describe("deltaDirection", () => {
  it("reads a rise as up", () => {
    expect(deltaDirection(8.1)).toBe("up");
  });

  it("reads a fall as down", () => {
    expect(deltaDirection(-3)).toBe("down");
  });

  it("treats no change, zero and nonsense as flat", () => {
    expect(deltaDirection(0)).toBe("flat");
    expect(deltaDirection(-0)).toBe("flat");
    expect(deltaDirection(Number.NaN)).toBe("flat");
  });
});

describe("formatDelta", () => {
  it("adds the sign and one decimal place", () => {
    expect(formatDelta(12.4)).toBe("+12.4%");
    expect(formatDelta(-3)).toBe("−3.0%");
  });

  it("keeps a zero without a sign", () => {
    expect(formatDelta(0)).toBe("0%");
  });

  it("takes a different precision", () => {
    expect(formatDelta(2.345, 2)).toBe("+2.35%");
  });
});
