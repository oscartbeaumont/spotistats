import { describe, expect, it } from "vitest";

import { segmentedOverflows } from "./segmentOverflow";

describe("segmentedOverflows", () => {
  it("reports a strip whose items run past its box", () => {
    expect(segmentedOverflows(520, 390)).toBe(true);
  });

  it("does not report an exact fit", () => {
    expect(segmentedOverflows(390, 390)).toBe(false);
  });

  it("reports any real overflow, however small", () => {
    expect(segmentedOverflows(391, 390)).toBe(true);
  });

  it("never reports a strip that is narrower than its box", () => {
    expect(segmentedOverflows(300, 390)).toBe(false);
  });
});
