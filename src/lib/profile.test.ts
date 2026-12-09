import { describe, expect, it } from "vitest";

import type { PublicProfile } from "~/api";

import {
  profileDescription,
  profileHours,
  profileListens,
  profilePath,
  profilePeriodChoices,
  profilePeriodLabel,
  profilePeriodShortLabel,
  profileSeo,
  profileSummaryFor,
  profileUpdatedLabel,
} from "./profile";

const view = (overrides: Partial<PublicProfile> = {}): PublicProfile => ({
  username: "danalopez",
  displayName: "Dana Lopez",
  avatarUrl: null,
  period: "30d",
  periods: ["30d"],
  totals: {
    listens: 1734,
    listeningMs: 83.9 * 3_600_000,
    artists: 96,
    streak: { current: 12, longest: 31 },
  },
  topArtists: [{ name: "Low Season", listens: 61, imageUrl: null }],
  topTracks: [
    { name: "Neon Hours", artistNames: "Low Season", imageUrl: null },
  ],
  summaries: [],
  summaryVersion: "abc.def",
  updatedAt: 1_000,
  ...overrides,
});

describe("profilePath", () => {
  it("encodes a name for the URL", () => {
    expect(profilePath("danalopez")).toBe("/@danalopez");
    expect(profilePath("a b")).toBe("/@a%20b");
  });
});

describe("period labels", () => {
  it("uses the design's desktop and phone wording", () => {
    expect(profilePeriodLabel("30d")).toBe("Last 30 days");
    expect(profilePeriodShortLabel("30d")).toBe("30 days");
    expect(profilePeriodLabel("all")).toBe("All time");
  });
});

describe("profile numbers", () => {
  it("groups listens and keeps one decimal of hours", () => {
    expect(profileListens(1734)).toBe("1,734");
    expect(profileHours(83.9 * 3_600_000)).toBe("83.9");
    expect(profileHours(-1)).toBe("0.0");
  });
});

describe("profileUpdatedLabel", () => {
  it("reads as a short relative time", () => {
    const now = 10_000_000;

    expect(profileUpdatedLabel(now - 10_000, now)).toBe("just now");
    expect(profileUpdatedLabel(now - 2 * 60_000, now)).toBe("2 minutes ago");
    expect(profileUpdatedLabel(now - 60 * 60_000, now)).toBe("1 hour ago");
    expect(profileUpdatedLabel(now - 3 * 24 * 60 * 60_000, now)).toBe(
      "3 days ago",
    );
    // A clock that moved backwards must not produce "in -3 minutes".
    expect(profileUpdatedLabel(now + 60_000, now)).toBe("just now");
  });
});

describe("profileDescription", () => {
  it("uses the specified totals template", () => {
    expect(profileDescription(view())).toBe(
      "83.9 hours, 1,734 plays and top artists, updated live.",
    );
  });

  it("never mentions a block the owner hid", () => {
    expect(profileDescription(view({ topArtists: null }))).toBe(
      "83.9 hours, 1,734 plays and top tracks, updated live.",
    );
    expect(
      profileDescription(view({ topArtists: null, topTracks: null })),
    ).toBe("83.9 hours and 1,734 plays, updated live.");
    expect(
      profileDescription(view({ totals: null, topTracks: null })),
    ).toBe("Top artists on Spotistats, updated live.");
    expect(
      profileDescription(
        view({ totals: null, topArtists: null, topTracks: null }),
      ),
    ).toBe("Dana Lopez on Spotistats.");
  });
});

describe("profileSeo", () => {
  it("builds the title, versioned card and canonical URL", () => {
    expect(profileSeo(view())).toMatchObject({
      title: "Dana Lopez (@danalopez) — Spotistats listening stats",
      description: "83.9 hours, 1,734 plays and top artists, updated live.",
      image: expect.stringMatching(/\/@danalopez\/og\.png\?v=abc\.def$/),
      canonical: "https://spotistats.otbeaumont.me/@danalopez",
    });
  });
});

describe("profilePeriodChoices", () => {
  it("lists only the enabled periods, in their stored order", () => {
    expect(profilePeriodChoices(["30d", "all"])).toEqual([
      { value: "30d", label: "30 days" },
      { value: "all", label: "All time" },
    ]);
  });
});

describe("profileSummaryFor", () => {
  const firstSummary = {
    period: "30d" as const,
    totals: view().totals,
    topArtists: [{ name: "Low Season", listens: 61, imageUrl: null }],
    topTracks: [
      { name: "Neon Hours", artistNames: "Low Season", imageUrl: null },
    ],
  };

  const yearlySummary = {
    period: "1y" as const,
    totals: null,
    topArtists: null,
    topTracks: null,
  };

  it("picks the block for the chosen period", () => {
    const withSummaries = view({
      summaries: [firstSummary, yearlySummary],
    });

    expect(profileSummaryFor(withSummaries, "30d")).toBe(firstSummary);
    expect(profileSummaryFor(withSummaries, "1y")).toBe(yearlySummary);
  });

  it("uses the default fields when a snapshot has no summaries", () => {
    const old = view({ summaries: [] });

    expect(profileSummaryFor(old, "all")).toEqual({
      period: "30d",
      totals: old.totals,
      topArtists: old.topArtists,
      topTracks: old.topTracks,
    });
  });

  it("falls back to the first summary when the period is not published", () => {
    const withSummaries = view({
      summaries: [firstSummary, yearlySummary],
    });

    expect(profileSummaryFor(withSummaries, "6m")).toBe(firstSummary);
  });

  it("keeps a hidden block null instead of inventing one", () => {
    const withSummaries = view({
      summaries: [firstSummary, yearlySummary],
    });
    const hidden = profileSummaryFor(withSummaries, "1y");

    expect(hidden.totals).toBeNull();
    expect(hidden.topArtists).toBeNull();
    expect(hidden.topTracks).toBeNull();
  });

  it("carries the stored covers the ranked lists draw", () => {
    const withCovers = view({
      summaries: [
        {
          period: "30d",
          totals: null,
          topArtists: [
            {
              name: "Low Season",
              listens: 61,
              imageUrl: "https://i.scdn.co/image/artist",
            },
          ],
          topTracks: [
            { name: "Neon Hours", artistNames: "Low Season", imageUrl: null },
          ],
        },
      ],
    });
    const summary = profileSummaryFor(withCovers, "30d");

    expect(summary.topArtists?.[0]?.imageUrl).toBe(
      "https://i.scdn.co/image/artist",
    );
    expect(summary.topTracks?.[0]?.imageUrl).toBeNull();
  });
});
