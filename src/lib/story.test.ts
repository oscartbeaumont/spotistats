import { describe, expect, it } from "vitest";

import type { ListeningInsights } from "~/api";

import {
  buildStoryCards,
  formatDaysLabel,
  listeningTimeHeadline,
  storyRangeLabel,
  type StoryCard,
} from "./story";

const makeInsights = (): ListeningInsights => ({
  generatedAt: 0,
  totals: {
    listens: 100,
    tracks: 20,
    artists: 10,
    listeningMs: 3_600_000 * 5,
    activeDays: 5,
    newTracks: 4,
    firstPlayedAtMs: 0,
    lastPlayedAtMs: 0,
  },
  streak: { current: 3, longest: 7, longestEndedOn: "2026-01-01" },
  hours: [
    0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 5, 10, 2, 0,
  ],
  weekdays: [0, 0, 0, 0, 0, 0, 0],
  trend: [{ bucket: "2026-01", listens: 100, listeningMs: 3_600_000 }],
  trendUnit: "month",
  topTracks: [
    { trackId: "t1", name: "Song One", artistNames: "Artist A", imageUrl: null, externalUrl: null, listens: 30 },
    { trackId: "t2", name: "Song Two", artistNames: "Artist B", imageUrl: null, externalUrl: null, listens: 20 },
    { trackId: "t3", name: "Song Three", artistNames: "Artist C", imageUrl: null, externalUrl: null, listens: 10 },
    { trackId: "t4", name: "Song Four", artistNames: "Artist D", imageUrl: null, externalUrl: null, listens: 5 },
    { trackId: "t5", name: "Song Five", artistNames: "Artist E", imageUrl: null, externalUrl: null, listens: 4 },
    { trackId: "t6", name: "Song Six", artistNames: "Artist F", imageUrl: null, externalUrl: null, listens: 3 },
  ],
  topArtists: [
    { name: "Artist 1", listens: 40, tracks: 10 },
    { name: "Artist 2", listens: 30, tracks: 8 },
    { name: "Artist 3", listens: 20, tracks: 6 },
    { name: "Artist 4", listens: 10, tracks: 4 },
    { name: "Artist 5", listens: 5, tracks: 2 },
    { name: "Artist 6", listens: 4, tracks: 1 },
  ],
  onePlayTracks: 3,
  lateNightListens: 12,
  busiestDay: { date: "2026-10-20", listens: 15 },
});

const kinds = (cards: StoryCard[]) => cards.map((card) => card.kind);

const patch = (overrides: Partial<ListeningInsights>): ListeningInsights => ({
  ...makeInsights(),
  ...overrides,
});

describe("storyRangeLabel", () => {
  it("labels the supported ranges in uppercase", () => {
    expect(storyRangeLabel("week")).toBe("LAST 7 DAYS");
    expect(storyRangeLabel("month")).toBe("LAST 30 DAYS");
    expect(storyRangeLabel("sixMonths")).toBe("LAST 6 MONTHS");
    expect(storyRangeLabel("all")).toBe("ALL TIME");
    expect(storyRangeLabel("custom")).toBe("CUSTOM RANGE");
  });
});

describe("listeningTimeHeadline", () => {
  it("uses minutes under two hours", () => {
    expect(listeningTimeHeadline(90 * 60_000)).toEqual({
      headline: "90",
      unit: "MINUTES",
    });
  });

  it("prefers hours from two hours up", () => {
    expect(listeningTimeHeadline(120 * 60_000)).toEqual({
      headline: "2.0",
      unit: "HOURS",
    });
    expect(listeningTimeHeadline(3 * 3_600_000 + 600_000)).toEqual({
      headline: "3.2",
      unit: "HOURS",
    });
  });
});

describe("formatDaysLabel", () => {
  it("is null under a whole day", () => {
    expect(formatDaysLabel(0)).toBeNull();
    expect(formatDaysLabel(86_399_999)).toBeNull();
  });

  it("reports whole and fractional days", () => {
    expect(formatDaysLabel(86_400_000)).toBe("1 day of non-stop music");
    expect(formatDaysLabel(2 * 86_400_000)).toBe("2 days of non-stop music");
    expect(formatDaysLabel(1.5 * 86_400_000)).toBe("1.5 days of non-stop music");
  });
});

describe("buildStoryCards", () => {
  it("always keeps the intro and summary, first and last", () => {
    const cards = buildStoryCards(makeInsights(), "month");

    expect(kinds(cards)).toEqual([
      "intro",
      "time",
      "topArtist",
      "topTrack",
      "hours",
      "streak",
      "busiest",
      "summary",
    ]);
    expect(cards[0]?.kind).toBe("intro");
    expect(cards.at(-1)?.kind).toBe("summary");
  });

  it("slices the top lists to ranks 2–5", () => {
    const cards = buildStoryCards(makeInsights(), "month");
    const topArtist = cards.find((card) => card.kind === "topArtist");

    expect(topArtist).toMatchObject({
      kind: "topArtist",
      name: "Artist 1",
      listens: 40,
    });

    const artist = topArtist as Extract<StoryCard, { kind: "topArtist" }>;

    expect(artist.ranks.map((rank) => rank.rank)).toEqual([2, 3, 4, 5]);
    expect(artist.ranks.map((rank) => rank.name)).toEqual([
      "Artist 2",
      "Artist 3",
      "Artist 4",
      "Artist 5",
    ]);

    const topTrack = cards.find((card) => card.kind === "topTrack") as Extract<
      StoryCard,
      { kind: "topTrack" }
    >;

    expect(topTrack.ranks.map((rank) => rank.rank)).toEqual([2, 3, 4, 5]);
    expect(topTrack.ranks[0]?.name).toBe("Song Two");
  });

  it("skips every card whose data is empty", () => {
    const empty = patch({
      totals: { ...makeInsights().totals, listeningMs: 0 },
      topArtists: [],
      topTracks: [],
      hours: Array.from({ length: 24 }, () => 0),
      streak: { current: 0, longest: 1, longestEndedOn: null },
      busiestDay: null,
      onePlayTracks: 0,
      lateNightListens: 0,
    });

    expect(kinds(buildStoryCards(empty, "month"))).toEqual([
      "intro",
      "summary",
    ]);
  });

  it("drops the streak card when the longest run is under two days", () => {
    const short = patch({
      streak: { current: 1, longest: 1, longestEndedOn: null },
    });

    expect(kinds(buildStoryCards(short, "month"))).not.toContain("streak");
  });

  it("keeps the hours card and finds the peak hour", () => {
    const cards = buildStoryCards(makeInsights(), "month");
    const hours = cards.find((card) => card.kind === "hours") as Extract<
      StoryCard,
      { kind: "hours" }
    >;

    expect(hours.peakHour).toBe(21);
    expect(hours.lateNightText).toBe("12 plays after midnight — night owl");
  });
});
