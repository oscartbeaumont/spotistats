import { describe, expect, it } from "vitest";

import { isCurrentPage } from "./paging";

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
