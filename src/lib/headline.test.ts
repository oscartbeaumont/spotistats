import { describe, expect, it } from "vitest";

import {
  emptyHeadline,
  headlineCandidates,
  headlineCharacterLimit,
  headlineFor,
  historyOffHeadline,
  noDataHeadline,
} from "./headline";

const hour = 3_600_000;

const rich = {
  listeningMs: 83.9 * hour,
  range: "30d" as const,
  topArtist: "Low Season",
  peakHour: 12,
  listens: 1_734,
  change: 12.4,
};

describe("headlineFor", () => {
  it("uses the hours, artist and peak hour when they fit", () => {
    expect(headlineFor(rich)).toBe(
      "83.9 hours of music this month, mostly Low Season at noon.",
    );
  });

  it("drops to the play count when even the artist template overflows", () => {
    const sentence = headlineFor({
      ...rich,
      topArtist: "An Artist Name Long Enough To Push Templates Over The Limit",
    });

    expect(sentence).toBe("1,734 plays this month.");
    expect(sentence.length).toBeLessThanOrEqual(headlineCharacterLimit);
  });

  it("falls back to the play count when every richer sentence overflows", () => {
    const sentence = headlineFor({
      ...rich,
      topArtist: "An Artist Name Long Enough To Push Every Other Template Over Sixty Characters",
      peakHour: null,
    });

    expect(sentence).toBe("1,734 plays this month.");
  });

  it("skips the hours sentence when no duration was recorded", () => {
    expect(headlineFor({ ...rich, listeningMs: 0 })).toBe(
      "More plays than the previous month, mostly Low Season.",
    );
  });

  it("has a sentence without an artist", () => {
    expect(headlineFor({ ...rich, topArtist: null, peakHour: null })).toBe(
      "83.9 hours of music this month.",
    );
  });

  it("keeps every candidate inside the cap for ordinary data", () => {
    for (const range of ["7d", "30d", "6m", "1y", "all", "custom"] as const) {
      const candidates = headlineCandidates({ ...rich, range });

      expect(candidates.at(-1)?.length ?? Infinity).toBeLessThanOrEqual(
        headlineCharacterLimit,
      );
    }
  });
});

describe("emptyHeadline", () => {
  it("has no empty sentence once there are plays", () => {
    expect(emptyHeadline(true, true)).toBeNull();
  });

  it("tells a new account where history starts", () => {
    expect(emptyHeadline(false, true)).toBe(noDataHeadline);
  });

  it("tells an account with history off what to do", () => {
    expect(emptyHeadline(false, false)).toBe(historyOffHeadline);
  });
});
