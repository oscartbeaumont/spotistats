import { describe, expect, it } from "vitest";

import { barPairs, barPercents } from "./charts";

describe("barPercents", () => {
  it("scales the tallest value to 100", () => {
    expect(barPercents([0, 5, 10, 2.5])).toEqual([0, 50, 100, 25]);
  });

  it("leaves an empty series empty", () => {
    expect(barPercents([])).toEqual([]);
  });

  it("returns zeros when there is no data to scale against", () => {
    expect(barPercents([0, 0, 0])).toEqual([0, 0, 0]);
  });

  it("flattens negative and non-finite values rather than drawing them", () => {
    expect(barPercents([-4, Number.NaN, 8])).toEqual([0, 0, 100]);
  });
});

describe("barPairs", () => {
  it("scales both periods against the same maximum", () => {
    expect(barPairs([4, 8], [8, 4])).toEqual([
      { current: 50, previous: 100 },
      { current: 100, previous: 50 },
    ]);
  });

  it("pads the shorter series with a zero bar", () => {
    expect(barPairs([6], [3, 6])).toEqual([
      { current: 100, previous: 50 },
      { current: 0, previous: 100 },
    ]);
  });
});
