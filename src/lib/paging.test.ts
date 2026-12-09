import { describe, expect, it } from "vitest";

import {
  defaultTopView,
  isCurrentPage,
  normaliseTopView,
  parseTopRange,
  parseTopSource,
  topHref,
  topViewNeedsRewrite,
  topViewParams,
  topViewSearch,
} from "./paging";

describe("parseTopRange", () => {
  it("accepts the four ranges the page offers", () => {
    expect(parseTopRange("30d")).toBe("30d");
    expect(parseTopRange("6m")).toBe("6m");
    expect(parseTopRange("1y")).toBe("1y");
    expect(parseTopRange("all")).toBe("all");
  });

  it("rejects values the page does not offer", () => {
    expect(parseTopRange("7d")).toBeUndefined();
    expect(parseTopRange("custom")).toBeUndefined();
    expect(parseTopRange("nonsense")).toBeUndefined();
    expect(parseTopRange(undefined)).toBeUndefined();
    expect(parseTopRange("")).toBeUndefined();
  });

  it("rejects a repeated parameter rather than guessing", () => {
    expect(parseTopRange(["6m", "all"])).toBeUndefined();
  });
});

describe("parseTopSource", () => {
  it("accepts the three sources", () => {
    expect(parseTopSource("history")).toBe("history");
    expect(parseTopSource("spotify")).toBe("spotify");
    expect(parseTopSource("lastfm")).toBe("lastfm");
  });

  it("rejects anything else", () => {
    expect(parseTopSource("apple")).toBeUndefined();
    expect(parseTopSource(undefined)).toBeUndefined();
  });
});

describe("normaliseTopView", () => {
  it("defaults an empty URL to four weeks of history", () => {
    expect(normaliseTopView({})).toEqual(defaultTopView);
  });

  it("keeps a valid pair", () => {
    expect(normaliseTopView({ range: "6m", source: "lastfm" })).toEqual({
      range: "6m",
      source: "lastfm",
    });
  });

  it("falls back on invalid values one at a time", () => {
    expect(normaliseTopView({ range: "nonsense" })).toEqual(defaultTopView);
    expect(normaliseTopView({ source: "apple" })).toEqual(defaultTopView);
    expect(normaliseTopView({ range: "1y", source: "apple" })).toEqual({
      range: "1y",
      source: "history",
    });
  });

  it("keeps a year for history but moves a native ranking to six months", () => {
    expect(normaliseTopView({ range: "1y", source: "history" }).range).toBe("1y");
    expect(normaliseTopView({ range: "1y", source: "spotify" }).range).toBe("6m");
    expect(normaliseTopView({ range: "1y", source: "lastfm" }).range).toBe("6m");
  });

  it("keeps a native source on a range it does support", () => {
    expect(normaliseTopView({ range: "all", source: "spotify" })).toEqual({
      range: "all",
      source: "spotify",
    });
  });
});

describe("topViewParams", () => {
  it("omits both defaults", () => {
    expect(topViewParams(defaultTopView)).toEqual({
      range: undefined,
      source: undefined,
    });
  });

  it("writes only the values that differ from the defaults", () => {
    expect(topViewParams({ range: "30d", source: "spotify" })).toEqual({
      range: undefined,
      source: "spotify",
    });
    expect(topViewParams({ range: "6m", source: "history" })).toEqual({
      range: "6m",
      source: undefined,
    });
  });
});

describe("topViewSearch", () => {
  it("is empty for the default view", () => {
    expect(topViewSearch(defaultTopView)).toBe("");
  });

  it("writes range before source", () => {
    expect(topViewSearch({ range: "6m", source: "spotify" })).toBe(
      "?range=6m&source=spotify",
    );
  });
});

describe("topHref", () => {
  it("keeps the kind in the path and the view in the query", () => {
    expect(topHref("artists", defaultTopView)).toBe("/top/artists");
    expect(topHref("albums", { range: "1y", source: "history" })).toBe(
      "/top/albums?range=1y",
    );
  });
});

describe("topViewNeedsRewrite", () => {
  it("does not rewrite a clean default URL", () => {
    expect(topViewNeedsRewrite({}, defaultTopView)).toBe(false);
  });

  it("does not rewrite a canonical non-default URL", () => {
    expect(
      topViewNeedsRewrite(
        { range: "6m", source: "spotify" },
        { range: "6m", source: "spotify" },
      ),
    ).toBe(false);
  });

  it("rewrites a spelled-out default", () => {
    expect(
      topViewNeedsRewrite({ range: "30d", source: "history" }, defaultTopView),
    ).toBe(true);
  });

  it("rewrites an invalid or unavailable value", () => {
    expect(topViewNeedsRewrite({ range: "nonsense" }, defaultTopView)).toBe(true);
    expect(
      topViewNeedsRewrite(
        { range: "1y", source: "spotify" },
        { range: "6m", source: "spotify" },
      ),
    ).toBe(true);
    expect(
      topViewNeedsRewrite({ source: "spotify" }, defaultTopView),
    ).toBe(true);
  });

  it("rewrites a repeated parameter", () => {
    expect(
      topViewNeedsRewrite({ range: ["6m", "6m"] }, { range: "6m", source: "history" }),
    ).toBe(true);
  });

  it("ignores parameters it does not own", () => {
    const query = { range: "6m", utm_source: "newsletter" };

    expect(topViewNeedsRewrite(query, { range: "6m", source: "history" })).toBe(
      false,
    );
  });
});

describe("isCurrentPage", () => {
  it("accepts the current source by identity", () => {
    const page = {};

    expect(isCurrentPage(page, page)).toBe(true);
  });

  it("rejects a previous source", () => {
    expect(isCurrentPage({}, {})).toBe(false);
  });

  it("rejects having no source", () => {
    expect(isCurrentPage(null, {})).toBe(false);
    expect(isCurrentPage(null, null)).toBe(false);
  });
});
