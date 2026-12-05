import type { InsightsRange, ListeningInsights } from "~/api";

import {
  busiestIndex,
  DAY_MS,
  formatDay,
  listeningHours,
} from "./insights";

/**
 * The story palette. Each card picks a background; text is ink on the light
 * colours and paper on the dark ink one, which keeps every pair at AA.
 */
export const storyPalette = {
  green: "#1DB954",
  yellow: "#ffe14d",
  paper: "#f0ede8",
  ink: "#0a0a0a",
  pink: "#ff8fb1",
  blue: "#8ec5ff",
  orange: "#ff9f4a",
} as const;

export const storyInk = "#0a0a0a";
export const storyPaper = "#f0ede8";

/** Uppercase label for a range, e.g. `LAST 30 DAYS`. */
export function storyRangeLabel(range: InsightsRange): string {
  switch (range) {
    case "week":
      return "LAST 7 DAYS";
    case "month":
      return "LAST 30 DAYS";
    case "sixMonths":
      return "LAST 6 MONTHS";
    case "custom":
      return "CUSTOM RANGE";
    default:
      return "ALL TIME";
  }
}

/** The time card's headline number and its unit. */
export interface ListeningTimeHeadline {
  readonly headline: string;
  readonly unit: string;
}

/**
 * The time card headline. Hours read better once the range is long enough to
 * have passed two of them; shorter ranges stay in minutes.
 */
export function listeningTimeHeadline(ms: number): ListeningTimeHeadline {
  const minutes = Math.max(0, Math.round(ms / 60_000));

  if (minutes >= 120) {
    return { headline: listeningHours(ms).toFixed(1), unit: "HOURS" };
  }

  return { headline: minutes.toLocaleString(), unit: "MINUTES" };
}

/** `12.6 days of non-stop music`, or `null` when under a whole day. */
export function formatDaysLabel(ms: number): string | null {
  if (ms < DAY_MS) return null;

  const days = Math.round((ms / DAY_MS) * 10) / 10;
  const label = Number.isInteger(days) ? `${days}` : days.toFixed(1);
  const unit = days === 1 ? "day" : "days";

  return `${label} ${unit} of non-stop music`;
}

interface StoryCardBase {
  readonly background: string;
  readonly text: string;
}

export interface IntroCard extends StoryCardBase {
  readonly kind: "intro";
  readonly rangeLabel: string;
  readonly listens: number;
  readonly tracks: number;
  readonly artists: number;
}

export interface TimeCard extends StoryCardBase {
  readonly kind: "time";
  readonly headline: string;
  readonly unit: string;
  readonly daysText: string | null;
  readonly activeDays: number;
}

export interface TopArtistCard extends StoryCardBase {
  readonly kind: "topArtist";
  readonly name: string;
  readonly listens: number;
  readonly ranks: ReadonlyArray<{ rank: number; name: string; listens: number }>;
}

export interface TopTrackCard extends StoryCardBase {
  readonly kind: "topTrack";
  readonly name: string;
  readonly artistNames: string;
  readonly imageUrl: string | null;
  readonly listens: number;
  readonly ranks: ReadonlyArray<{ rank: number; name: string; artistNames: string }>;
}

export interface HoursCard extends StoryCardBase {
  readonly kind: "hours";
  readonly hours: ReadonlyArray<number>;
  readonly peakHour: number;
  readonly lateNightText: string | null;
}

export interface StreakCard extends StoryCardBase {
  readonly kind: "streak";
  readonly current: number;
  readonly longest: number;
}

export interface BusiestCard extends StoryCardBase {
  readonly kind: "busiest";
  readonly date: string;
  readonly plays: number;
  readonly onePlayText: string | null;
}

export interface SummaryCard extends StoryCardBase {
  readonly kind: "summary";
  readonly topArtist: string | null;
  readonly topSong: string | null;
  readonly plays: number;
  readonly hours: number;
  readonly streak: number;
}

export type StoryCard =
  | IntroCard
  | TimeCard
  | TopArtistCard
  | TopTrackCard
  | HoursCard
  | StreakCard
  | BusiestCard
  | SummaryCard;

/** The ranks 2–5 of a top list, with the list's own 1-based positions. */
function tailRanks<T extends { name: string }>(
  items: readonly T[],
): ReadonlyArray<{ rank: number; name: string }> {
  return items.slice(1, 5).map((item, index) => ({
    rank: index + 2,
    name: item.name,
  }));
}

/**
 * Builds the story cards for a set of insights. Cards whose data is empty are
 * skipped; the intro and summary always survive, so a story has at least two
 * cards. Pure: no clock, no DOM, only the insights and range in.
 */
export function buildStoryCards(
  insights: ListeningInsights,
  range: InsightsRange,
): StoryCard[] {
  const { totals } = insights;
  const cards: StoryCard[] = [];

  cards.push({
    kind: "intro",
    background: storyPalette.green,
    text: storyInk,
    rangeLabel: storyRangeLabel(range),
    listens: totals.listens,
    tracks: totals.tracks,
    artists: totals.artists,
  });

  if (totals.listeningMs > 0) {
    const time = listeningTimeHeadline(totals.listeningMs);

    cards.push({
      kind: "time",
      background: storyPalette.yellow,
      text: storyInk,
      headline: time.headline,
      unit: time.unit,
      daysText: formatDaysLabel(totals.listeningMs),
      activeDays: totals.activeDays,
    });
  }

  const topArtist = insights.topArtists[0];

  if (topArtist) {
    cards.push({
      kind: "topArtist",
      background: storyPalette.pink,
      text: storyInk,
      name: topArtist.name,
      listens: topArtist.listens,
      ranks: tailRanks(insights.topArtists).map((rank, index) => ({
        ...rank,
        listens: insights.topArtists[index + 1]?.listens ?? 0,
      })),
    });
  }

  const topTrack = insights.topTracks[0];

  if (topTrack) {
    cards.push({
      kind: "topTrack",
      background: storyPalette.blue,
      text: storyInk,
      name: topTrack.name,
      artistNames: topTrack.artistNames ?? "Unknown artist",
      imageUrl: topTrack.imageUrl,
      listens: topTrack.listens,
      ranks: tailRanks(insights.topTracks).map((rank, index) => ({
        ...rank,
        artistNames: insights.topTracks[index + 1]?.artistNames ?? "",
      })),
    });
  }

  const peakHour = busiestIndex(insights.hours);

  if (insights.hours.some((value) => value > 0) && peakHour !== null) {
    cards.push({
      kind: "hours",
      background: storyPalette.ink,
      text: storyPaper,
      hours: insights.hours,
      peakHour,
      lateNightText:
        insights.lateNightListens > 0
          ? `${insights.lateNightListens.toLocaleString()} plays after midnight — night owl`
          : null,
    });
  }

  if (insights.streak.longest >= 2) {
    cards.push({
      kind: "streak",
      background: storyPalette.orange,
      text: storyInk,
      current: insights.streak.current,
      longest: insights.streak.longest,
    });
  }

  if (insights.busiestDay) {
    cards.push({
      kind: "busiest",
      background: storyPalette.paper,
      text: storyInk,
      date: formatDay(insights.busiestDay.date),
      plays: insights.busiestDay.listens,
      onePlayText:
        insights.onePlayTracks > 0
          ? `${insights.onePlayTracks.toLocaleString()} songs you only played once`
          : null,
    });
  }

  cards.push({
    kind: "summary",
    background: storyPalette.green,
    text: storyInk,
    topArtist: topArtist?.name ?? null,
    topSong: topTrack?.name ?? null,
    plays: totals.listens,
    hours: listeningHours(totals.listeningMs),
    streak: insights.streak.current,
  });

  return cards;
}
