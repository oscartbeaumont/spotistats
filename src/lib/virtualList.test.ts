import { describe, expect, it } from "vitest";

import {
  offsetForPage,
  pageForIndex,
  pagesForWindow,
  virtualWindow,
} from "./virtualList";

describe("virtualWindow", () => {
  it("renders the rows around the viewport plus overscan", () => {
    expect(
      virtualWindow({
        scrollTop: 680,
        viewportHeight: 680,
        listTop: 0,
        rowHeight: 68,
        total: 400,
        overscan: 2,
      }),
    ).toEqual({ start: 8, end: 22 });
  });

  it("clamps to the start and end of the list", () => {
    expect(
      virtualWindow({
        scrollTop: 0,
        viewportHeight: 200,
        listTop: 0,
        total: 400,
        overscan: 5,
      }).start,
    ).toBe(0);

    expect(
      virtualWindow({
        scrollTop: 27_200,
        viewportHeight: 680,
        listTop: 0,
        total: 400,
        overscan: 5,
      }).end,
    ).toBe(400);
  });

  it("renders the first rows when the list starts below the viewport", () => {
    expect(
      virtualWindow({
        scrollTop: 0,
        viewportHeight: 680,
        listTop: 1_000,
        total: 400,
        overscan: 0,
      }),
    ).toEqual({ start: 0, end: 10 });
  });

  it("renders nothing for an empty list", () => {
    expect(
      virtualWindow({
        scrollTop: 0,
        viewportHeight: 680,
        listTop: 0,
        total: 0,
      }),
    ).toEqual({ start: 0, end: 0 });
  });

  it("keeps a sane default row height", () => {
    expect(
      virtualWindow({
        scrollTop: 0,
        viewportHeight: 68,
        listTop: 0,
        rowHeight: 0,
        total: 10,
        overscan: 0,
      }),
    ).toEqual({ start: 0, end: 1 });
  });
});

describe("pagesForWindow", () => {
  it("lists every page the window touches", () => {
    expect(pagesForWindow({ start: 8, end: 22 }, 12)).toEqual([0, 1]);
  });

  it("is empty for an empty window", () => {
    expect(pagesForWindow({ start: 4, end: 4 }, 12)).toEqual([]);
  });
});

describe("pageForIndex", () => {
  it("maps a row to its page", () => {
    expect(pageForIndex(0, 12)).toBe(0);
    expect(pageForIndex(11, 12)).toBe(0);
    expect(pageForIndex(12, 12)).toBe(1);
  });
});

describe("offsetForPage", () => {
  it("stops at the end of a known list", () => {
    expect(offsetForPage(0, 12, 24)).toBe(0);
    expect(offsetForPage(1, 12, 24)).toBe(12);
    expect(offsetForPage(2, 12, 24)).toBeNull();
  });

  it("keeps going when the total is unknown", () => {
    expect(offsetForPage(9, 12, null)).toBe(108);
  });
});