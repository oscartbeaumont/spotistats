import { describe, expect, it } from "vitest";

import { normalise } from "./matching";

describe("normalise", () => {
  it("folds case, accents and punctuation", () => {
    expect(normalise("  Beyoncé — Halo! ")).toBe("beyonce halo");
  });

  it("keeps non-Latin scripts", () => {
    expect(normalise("夜に駆ける")).toBe("夜に駆ける");
    expect(normalise("Кино")).toBe("кино");
  });

  it("expands ampersands", () => {
    expect(normalise("Simon & Garfunkel")).toBe("simon and garfunkel");
  });

  it("drops featuring credits", () => {
    expect(normalise("Song (feat. Someone)")).toBe("song");
    expect(normalise("Song - ft. Someone")).toBe("song");
    expect(normalise("M83 feat. Someone")).toBe("m83");
  });

  it("drops version labels", () => {
    expect(normalise("Song - 2011 Remaster")).toBe("song");
    expect(normalise("Song (Remastered)")).toBe("song");
    expect(normalise("Song (Radio Edit)")).toBe("song");
    expect(normalise("Song (Live)")).toBe("song");
  });

  it("keeps words that only look like credits", () => {
    expect(normalise("Dance with Me")).toBe("dance with me");
  });
});
