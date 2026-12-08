import { describe, expect, it } from "vitest";

import { initialsFor } from "./initials";

describe("initialsFor", () => {
  it("takes the first letters of the first two words", () => {
    expect(initialsFor("Dana Lopez")).toBe("DL");
  });

  it("drops extra words", () => {
    expect(initialsFor("Dana Maria Lopez")).toBe("DM");
  });

  it("works with one word", () => {
    expect(initialsFor("Prince")).toBe("P");
  });

  it("ignores extra whitespace", () => {
    expect(initialsFor("  dana   lopez ")).toBe("DL");
  });

  it("has no initials for an empty name", () => {
    expect(initialsFor("")).toBe("");
  });
});
