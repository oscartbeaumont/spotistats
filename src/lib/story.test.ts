import { describe, expect, it } from "vitest";

import type { ListeningInsights } from "~/api";

import {
  activeDaysLabel,
  averageDailyListening,
  buildStoryCards,
  daysOfMusic,
  storyMonthName,
  listeningTimeHeadline,
  statsRangeFromParam,
  storyPath,
  storyRangeDays,
  weekStartFromParam,
  storyRangeFromStats,
  storyRangeLabel,
  storyShareLabel,
  storyShareUrl,
  storySummaryLabel,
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

describe("daysOfMusic", () => {
  it("is null under a whole day", () => {
    expect(daysOfMusic(0)).toBeNull();
    expect(daysOfMusic(86_399_999)).toBeNull();
  });

  it("reports whole and fractional days", () => {
    expect(daysOfMusic(86_400_000)).toBe("1 day");
    expect(daysOfMusic(2 * 86_400_000)).toBe("2 days");
    expect(daysOfMusic(1.5 * 86_400_000)).toBe("1.5 days");
  });
});

describe("averageDailyListening", () => {
  it("divides the listening across the range's length", () => {
    expect(averageDailyListening(30 * 60_000, 1, 1)).toBe("30m");
    expect(averageDailyListening(3 * 3_600_000, 1, 1)).toBe("3h");
    expect(averageDailyListening(83.9 * 3_600_000, 30, 28)).toBe("2h 48m");
  });

  it("falls back to the days with music when the range is open-ended", () => {
    expect(averageDailyListening(2 * 3_600_000, null, 2)).toBe("1h");
  });

  it("is null when there is no day to divide by", () => {
    expect(averageDailyListening(3_600_000, null, 0)).toBeNull();
    expect(averageDailyListening(0, 0, 0)).toBeNull();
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

  it("has no story at all when the range has no plays", () => {
    const empty = patch({
      totals: {
        ...makeInsights().totals,
        listens: 0,
        listeningMs: 0,
        tracks: 0,
        artists: 0,
        activeDays: 0,
      },
      topArtists: [],
      topTracks: [],
      hours: Array.from({ length: 24 }, () => 0),
      streak: { current: 0, longest: 0, longestEndedOn: null },
      busiestDay: null,
      onePlayTracks: 0,
      lateNightListens: 0,
    });

    expect(buildStoryCards(empty, "month")).toEqual([]);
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

  it("labels a named week without changing its numbers", () => {
    const cards = buildStoryCards(makeInsights(), "week", {
      rangeLabel: "WEEK OF 30 NOV – 6 DEC, 2026",
    });
    const intro = cards[0] as Extract<StoryCard, { kind: "intro" }>;

    expect(intro.rangeLabel).toBe("WEEK OF 30 NOV – 6 DEC, 2026");
    expect(intro.listens).toBe(100);
  });

  it("keeps the hours card and finds the peak hour", () => {
    const cards = buildStoryCards(makeInsights(), "month");
    const hours = cards.find((card) => card.kind === "hours") as Extract<
      StoryCard,
      { kind: "hours" }
    >;

    expect(hours.peakHour).toBe(21);
    expect(hours.lateNightText).toBe("12 plays between 10pm and 5am");
  });
});


describe("story ranges", () => {
  it("maps every overview range onto the story's labels", () => {
    expect(storyRangeFromStats("7d")).toBe("week");
    expect(storyRangeFromStats("30d")).toBe("month");
    expect(storyRangeFromStats("6m")).toBe("sixMonths");
    expect(storyRangeFromStats("1y")).toBe("year");
    expect(storyRangeFromStats("all")).toBe("all");
    expect(storyRangeFromStats("custom")).toBe("custom");
  });

  it("labels the year range the stats presets do not have", () => {
    expect(storyRangeLabel("year")).toBe("LAST YEAR");
    expect(storySummaryLabel("month")).toBe("YOUR 30 DAYS");
    expect(storySummaryLabel("year")).toBe("YOUR YEAR");
    expect(storySummaryLabel("all")).toBe("YOUR ALL TIME");
  });

  it("knows how long each fixed range is", () => {
    expect(storyRangeDays("week")).toBe(7);
    expect(storyRangeDays("month")).toBe(30);
    expect(storyRangeDays("sixMonths")).toBe(183);
    expect(storyRangeDays("year")).toBe(365);
    expect(storyRangeDays("all")).toBeNull();
    expect(storyRangeDays("custom")).toBeNull();
  });

  it("validates the range query value and falls back to a month", () => {
    expect(statsRangeFromParam("1y")).toBe("1y");
    expect(statsRangeFromParam("7d")).toBe("7d");
    expect(statsRangeFromParam("nonsense")).toBe("30d");
    expect(statsRangeFromParam(undefined)).toBe("30d");
  });

  it("counts active days against a fixed range, or alone when open-ended", () => {
    expect(activeDaysLabel(28, 30)).toBe("Active on 28 of 30 days");
    expect(activeDaysLabel(1128, null)).toBe("Active on 1,128 days");
  });
});

describe("the cards' derived numbers", () => {
  it("gives the time card its days of music and average day", () => {
    const time = buildStoryCards(makeInsights(), "month").find(
      (card) => card.kind === "time",
    ) as Extract<StoryCard, { kind: "time" }>;

    expect(time.daysOfMusic).toBeNull();
    expect(time.activeDays).toBe(5);
    expect(time.totalDays).toBe(30);
    expect(time.averagePerDay).toBe("10m");
  });

  it("carries the intro's hours and active-day count", () => {
    const intro = buildStoryCards(makeInsights(), "month")[0] as Extract<
      StoryCard,
      { kind: "intro" }
    >;

    expect(intro.hours).toBe(5);
    expect(intro.activeDays).toBe(5);
    expect(intro.totalDays).toBe(30);
  });

  it("gives the top artist its share of every play", () => {
    const artist = buildStoryCards(makeInsights(), "month").find(
      (card) => card.kind === "topArtist",
    ) as Extract<StoryCard, { kind: "topArtist" }>;

    expect(artist.share).toBe(40);
  });

  it("reports the late-night share of all plays", () => {
    const hours = buildStoryCards(makeInsights(), "month").find(
      (card) => card.kind === "hours",
    ) as Extract<StoryCard, { kind: "hours" }>;

    expect(hours.lateNightShare).toBe(12);
  });

  it("keeps the day the longest streak ended for the streak card", () => {
    const streak = buildStoryCards(makeInsights(), "month").find(
      (card) => card.kind === "streak",
    ) as Extract<StoryCard, { kind: "streak" }>;

    expect(streak.longestEndedOn).toBe("2026-01-01");
  });
});

describe("storyMonthName", () => {
  it("spells the month of a day out, regardless of locale", () => {
    expect(storyMonthName("2026-03-31")).toBe("March");
    expect(storyMonthName("2026-11-21")).toBe("November");
    expect(storyMonthName("nonsense")).toBe("nonsense");
  });
});

describe("storyShareLabel", () => {
  it("names the period the person is sharing", () => {
    expect(storyShareLabel("week")).toBe("Share your week");
    expect(storyShareLabel("month")).toBe("Share your month");
    expect(storyShareLabel("sixMonths")).toBe("Share your 6 months");
    expect(storyShareLabel("year")).toBe("Share your year");
    expect(storyShareLabel("custom")).toBe("Share your Rewind");
    expect(storyShareLabel("all")).toBe("Share your Rewind");
  });
});

describe("storyPath", () => {
  it("names the Rewind route and keeps the range", () => {
    expect(storyPath("30d", undefined, undefined)).toBe("/rewind?range=30d");
    expect(storyPath("7d", undefined, undefined)).toBe("/rewind?range=7d");
    expect(storyPath("all", undefined, undefined)).toBe("/rewind?range=all");
  });

  it("keeps a custom range's dates so the link opens the same window", () => {
    expect(storyPath("custom", "2026-11-09", "2026-12-08")).toBe(
      "/rewind?range=custom&from=2026-11-09&to=2026-12-08",
    );
  });

  it("omits a partial custom window", () => {
    expect(storyPath("custom", "2026-11-09", undefined)).toBe(
      "/rewind?range=custom",
    );
  });

  it("only asks for playback when the caller opts in", () => {
    expect(storyPath("30d", undefined, undefined, { play: true })).toBe(
      "/rewind?range=30d&play=1",
    );
    expect(storyPath("custom", "2026-11-09", "2026-12-08", { play: true })).toBe(
      "/rewind?range=custom&from=2026-11-09&to=2026-12-08&play=1",
    );
  });

  it("carries the selected week for the 7-day range", () => {
    expect(storyPath("7d", undefined, undefined, { week: "2026-11-30" })).toBe(
      "/rewind?range=7d&week=2026-11-30",
    );
    expect(
      storyPath("7d", undefined, undefined, { week: "2026-11-30", play: true }),
    ).toBe("/rewind?range=7d&week=2026-11-30&play=1");
  });

  it("ignores a week that is not a Monday, and weeks on other ranges", () => {
    expect(storyPath("7d", undefined, undefined, { week: "2026-12-02" })).toBe(
      "/rewind?range=7d",
    );
    expect(storyPath("30d", undefined, undefined, { week: "2026-11-30" })).toBe(
      "/rewind?range=30d",
    );
  });
});

describe("weekStartFromParam", () => {
  it("accepts a real Monday and rejects everything else", () => {
    expect(weekStartFromParam("2026-11-30")).toBe("2026-11-30");
    expect(weekStartFromParam("2026-12-02")).toBeUndefined();
    expect(weekStartFromParam("2026-02-30")).toBeUndefined();
    expect(weekStartFromParam("nonsense")).toBeUndefined();
    expect(weekStartFromParam(undefined)).toBeUndefined();
  });
});

describe("storyShareUrl", () => {
  it("publishes the plain range without forcing playback", () => {
    expect(storyShareUrl("https://spotistats.test", "30d", undefined, undefined)).toBe(
      "https://spotistats.test/rewind?range=30d",
    );
  });

  it("keeps a custom range's dates so the link opens the same story", () => {
    expect(
      storyShareUrl("https://spotistats.test", "custom", "2026-11-09", "2026-12-08"),
    ).toBe(
      "https://spotistats.test/rewind?range=custom&from=2026-11-09&to=2026-12-08",
    );
  });

  it("omits a partial custom window", () => {
    expect(
      storyShareUrl("https://spotistats.test", "custom", "2026-11-09", undefined),
    ).toBe("https://spotistats.test/rewind?range=custom");
  });

  it("carries the selected week so a shared week opens the same week", () => {
    expect(
      storyShareUrl(
        "https://spotistats.test",
        "7d",
        undefined,
        undefined,
        "2026-11-30",
      ),
    ).toBe("https://spotistats.test/rewind?range=7d&week=2026-11-30");
  });
});
