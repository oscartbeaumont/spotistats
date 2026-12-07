import { describe, expect, it } from "vitest";

import { coverFallback, coverPlaceholder } from "./images";

describe("coverFallback", () => {
  it("swaps a cover whose URL failed to load for the placeholder", () => {
    expect(coverFallback("https://i.scdn.co/image/ab67616d00001e02deadbeef")).toBe(
      coverPlaceholder,
    );
  });

  it("leaves the placeholder alone so a failed placeholder does not retry", () => {
    expect(coverFallback(coverPlaceholder)).toBeNull();
    expect(coverFallback(`https://spotistats.otbeaumont.me${coverPlaceholder}`)).toBeNull();
  });
});
