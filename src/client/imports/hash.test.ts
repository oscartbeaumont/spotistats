import { describe, expect, it } from "vitest";

import { stableHash } from "./hash";

describe("the play id hash", () => {
  it("is stable for the same play and differs for another", () => {
    const first = stableHash("file:csv", "spotify:track:1", 1_700_000_000_000);
    const again = stableHash("file:csv", "spotify:track:1", 1_700_000_000_000);
    const otherTime = stableHash("file:csv", "spotify:track:1", 1_700_000_001_000);

    expect(first).toBe(again);
    expect(first).toMatch(/^[0-9a-f]{16}$/);
    expect(first).not.toBe(otherTime);
  });

  it("keeps the parts distinct instead of concatenating them", () => {
    expect(stableHash("ab", "c")).not.toBe(stableHash("a", "bc"));
  });
});
