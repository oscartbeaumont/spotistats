import type { ListeningInsights, StatsRange } from "~/api";

import {
  busiestIndex,
  DAY_MS,
  formatDayShort,
  listeningHours,
  percentage,
} from "./insights";
import { startOfWeek } from "./weeks";

/**
 * The story palette, as token references rather than hex values: a slide only
 * names a tone and the design system owns the colour.
 */
export const storyPalette = {
  cobalt: "var(--color-cobalt)",
  butter: "var(--color-butter)",
  coral: "var(--color-coral)",
  lilac: "var(--color-lilac)",
  ink: "var(--color-ink)",
  paper: "var(--color-paper)",
} as const;

export const storyInk = "var(--color-ink)";
export const storyPaper = "var(--color-paper)";
export const storyWhite = "var(--color-surface)";

/**
 * The story speaks in the overview's older range names, plus a year: the
 * stats API has no one-year preset, and the story needs a label for it, so
 * this is a superset rather than a second enum.
 */
export type StoryRange =
  | "all"
  | "week"
  | "month"
  | "sixMonths"
  | "custom"
  | "year";

/** The overview's range, as the story labels it. */
export function storyRangeFromStats(range: StatsRange): StoryRange {
  switch (range) {
    case "7d":
      return "week";
    case "30d":
      return "month";
    case "6m":
      return "sixMonths";
    case "1y":
      return "year";
    case "custom":
      return "custom";
    default:
      return "all";
  }
}

/**
 * The `week` query value, validated as the Monday that names a week. Anything
 * else is ignored so a hand-edited link cannot ask for a half-week.
 */
export function weekStartFromParam(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;

  return startOfWeek(value) === value ? value : undefined;
}

/** The `range` query value, validated; anything else is the default month. */
export function statsRangeFromParam(value: string | undefined): StatsRange {
  switch (value) {
    case "7d":
    case "30d":
    case "6m":
    case "1y":
    case "all":
    case "custom":
      return value;
    default:
      return "30d";
  }
}

/** Uppercase label for a range, e.g. `LAST 30 DAYS`. */
export function storyRangeLabel(range: StoryRange): string {
  switch (range) {
    case "week":
      return "LAST 7 DAYS";
    case "month":
      return "LAST 30 DAYS";
    case "sixMonths":
      return "LAST 6 MONTHS";
    case "year":
      return "LAST YEAR";
    case "custom":
      return "CUSTOM RANGE";
    default:
      return "ALL TIME";
  }
}

/** The summary slide's possessive label, e.g. `YOUR 30 DAYS`. */
export function storySummaryLabel(range: StoryRange): string {
  switch (range) {
    case "week":
      return "YOUR 7 DAYS";
    case "month":
      return "YOUR 30 DAYS";
    case "sixMonths":
      return "YOUR 6 MONTHS";
    case "year":
      return "YOUR YEAR";
    case "custom":
      return "YOUR RANGE";
    default:
      return "YOUR ALL TIME";
  }
}

/**
 * How many days the range covers, for "28 of 30 days". `null` when the range
 * has no fixed length: all time and a custom range.
 */
export function storyRangeDays(range: StoryRange): number | null {
  switch (range) {
    case "week":
      return 7;
    case "month":
      return 30;
    case "sixMonths":
      return 183;
    case "year":
      return 365;
    default:
      return null;
  }
}

/**
 * The Rewind address for a range. A custom range carries its dates, or the
 * person opening the link would see the 30-day fallback.
 *
 * `play=1` is opt-in and only added by the Overview's plain click, which is
 * the gesture that lets the browser start audio. Share links deliberately
 * leave it out: opening someone else's link should not try to play.
 */
export function storyPath(
  range: StatsRange,
  from: string | undefined,
  to: string | undefined,
  options: { readonly play?: boolean; readonly week?: string } = {},
): string {
  const query = new URLSearchParams({ range });

  if (range === "custom" && from !== undefined && to !== undefined) {
    query.set("from", from);
    query.set("to", to);
  }

  // A week only narrows the 7-day range; any other range is its own period.
  const week = weekStartFromParam(options.week);

  if (range === "7d" && week !== undefined) query.set("week", week);

  if (options.play === true) query.set("play", "1");

  return `/rewind?${query.toString()}`;
}

/** The absolute Rewind address the summary's Share action publishes. */
export function storyShareUrl(
  origin: string,
  range: StatsRange,
  from: string | undefined,
  to: string | undefined,
  week?: string,
): string {
  return `${origin}${storyPath(range, from, to, { week })}`;
}

/** The summary's share action: "Share your month", "Share your week", … */
export function storyShareLabel(range: StoryRange): string {
  switch (range) {
    case "week":
      return "Share your week";
    case "month":
      return "Share your month";
    case "sixMonths":
      return "Share your 6 months";
    case "year":
      return "Share your year";
    default:
      return "Share your Rewind";
  }
}

/** "Active on 28 of 30 days", or just the count when the range is open-ended. */
export function activeDaysLabel(activeDays: number, totalDays: number | null): string {
  if (totalDays === null) return `Active on ${activeDays.toLocaleString()} days`;

  return `Active on ${activeDays.toLocaleString()} of ${totalDays.toLocaleString()} days`;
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

const monthNames = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
] as const;

/** The month of a `YYYY-MM-DD` day, spelled out for "in March". */
export function storyMonthName(day: string): string {
  const [, month] = day.split("-").map(Number);

  return monthNames[(month ?? 0) - 1] ?? day;
}

/** `3.5 days`, `1 day`, or `null` when under a whole day. */
export function daysOfMusic(ms: number): string | null {
  if (ms < DAY_MS) return null;

  const days = Math.round((ms / DAY_MS) * 10) / 10;
  const label = Number.isInteger(days) ? `${days}` : days.toFixed(1);

  return `${label} ${days === 1 ? "day" : "days"}`;
}

/**
 * Listening a day: across the whole range, or across the days that had music
 * when the range has no fixed length. `2h 48m`, or `null` when there is no
 * day to divide by.
 */
export function averageDailyListening(
  ms: number,
  totalDays: number | null,
  activeDays: number,
): string | null {
  const days = totalDays ?? activeDays;

  if (days <= 0) return null;

  const minutes = Math.round(ms / 60_000 / days);
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;

  if (hours === 0) return `${minutes}m`;

  return rest === 0 ? `${hours}h` : `${hours}h ${rest}m`;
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
  readonly hours: number;
  readonly activeDays: number;
  readonly totalDays: number | null;
}

export interface TimeCard extends StoryCardBase {
  readonly kind: "time";
  readonly headline: string;
  readonly unit: string;
  /** The range's listening as `3.5 days`, or null under a day. */
  readonly daysOfMusic: string | null;
  readonly activeDays: number;
  readonly totalDays: number | null;
  /** The average day's listening, or null when there is no day to divide by. */
  readonly averagePerDay: string | null;
}

export interface TopArtistCard extends StoryCardBase {
  readonly kind: "topArtist";
  readonly name: string;
  readonly listens: number;
  /** The artist's share of every play in the range, as a whole percent. */
  readonly share: number;
  readonly ranks: ReadonlyArray<{ rank: number; name: string; listens: number }>;
}

export interface TopTrackCard extends StoryCardBase {
  readonly kind: "topTrack";
  readonly name: string;
  readonly artistNames: string;
  readonly imageUrl: string | null;
  readonly listens: number;
  readonly ranks: ReadonlyArray<{
    rank: number;
    name: string;
    artistNames: string;
    listens: number;
  }>;
}

export interface HoursCard extends StoryCardBase {
  readonly kind: "hours";
  readonly hours: ReadonlyArray<number>;
  readonly peakHour: number;
  readonly lateNightText: string | null;
  /** The late-night share of all plays, or null when the range is empty. */
  readonly lateNightShare: number | null;
}

export interface StreakCard extends StoryCardBase {
  readonly kind: "streak";
  readonly current: number;
  readonly longest: number;
  /** The last day of the longest run, for "Longest: 31 days, in March". */
  readonly longestEndedOn: string | null;
}

export interface BusiestCard extends StoryCardBase {
  readonly kind: "busiest";
  readonly date: string;
  readonly dateIso: string;
  readonly plays: number;
  readonly onePlayText: string | null;
}

export interface SummaryCard extends StoryCardBase {
  readonly kind: "summary";
  readonly rangeLabel: string;
  readonly shareLabel: string;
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

/** Copy overrides for a range the caller can label more precisely. */
export interface StoryCardOptions {
  /** The intro's range label, e.g. a named week instead of "LAST 7 DAYS". */
  readonly rangeLabel?: string;
  /** The summary's possessive label, e.g. "YOUR WEEK OF 30 NOV". */
  readonly summaryLabel?: string;
}

/**
 * Builds the story cards for a set of insights. A range with no plays has no
 * story at all: showing an intro and summary full of zeros would claim a
 * listening history the account does not have. Otherwise cards whose data is
 * empty are skipped, and the intro and summary always survive. Pure: no clock,
 * no DOM, only the insights and range in.
 */
export function buildStoryCards(
  insights: ListeningInsights,
  range: StoryRange,
  options: StoryCardOptions = {},
): StoryCard[] {
  const { totals } = insights;
  const totalDays = storyRangeDays(range);

  if (totals.listens <= 0) return [];

  const cards: StoryCard[] = [];

  cards.push({
    kind: "intro",
    background: storyPalette.cobalt,
    text: storyWhite,
    rangeLabel: options.rangeLabel ?? storyRangeLabel(range),
    listens: totals.listens,
    tracks: totals.tracks,
    artists: totals.artists,
    hours: listeningHours(totals.listeningMs),
    activeDays: totals.activeDays,
    totalDays,
  });

  if (totals.listeningMs > 0) {
    const time = listeningTimeHeadline(totals.listeningMs);

    cards.push({
      kind: "time",
      background: storyPalette.butter,
      text: storyInk,
      headline: time.headline,
      unit: time.unit,
      daysOfMusic: daysOfMusic(totals.listeningMs),
      activeDays: totals.activeDays,
      totalDays,
      averagePerDay: averageDailyListening(
        totals.listeningMs,
        totalDays,
        totals.activeDays,
      ),
    });
  }

  const topArtist = insights.topArtists[0];

  if (topArtist) {
    cards.push({
      kind: "topArtist",
      background: storyPalette.coral,
      text: storyInk,
      name: topArtist.name,
      listens: topArtist.listens,
      share: percentage(topArtist.listens, totals.listens),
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
      background: storyPalette.lilac,
      text: storyInk,
      name: topTrack.name,
      artistNames: topTrack.artistNames ?? "Unknown artist",
      imageUrl: topTrack.imageUrl,
      listens: topTrack.listens,
      ranks: tailRanks(insights.topTracks).map((rank, index) => ({
        ...rank,
        artistNames: insights.topTracks[index + 1]?.artistNames ?? "",
        listens: insights.topTracks[index + 1]?.listens ?? 0,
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
          ? `${insights.lateNightListens.toLocaleString()} plays between 10pm and 5am`
          : null,
      lateNightShare:
        totals.listens > 0
          ? percentage(insights.lateNightListens, totals.listens)
          : null,
    });
  }

  if (insights.streak.longest >= 2) {
    cards.push({
      kind: "streak",
      background: storyPalette.butter,
      text: storyInk,
      current: insights.streak.current,
      longest: insights.streak.longest,
      longestEndedOn: insights.streak.longestEndedOn,
    });
  }

  if (insights.busiestDay) {
    cards.push({
      kind: "busiest",
      background: storyPalette.paper,
      text: storyInk,
      date: formatDayShort(insights.busiestDay.date),
      dateIso: insights.busiestDay.date,
      plays: insights.busiestDay.listens,
      onePlayText:
        insights.onePlayTracks > 0
          ? `${insights.onePlayTracks.toLocaleString()} songs you only played once`
          : null,
    });
  }

  cards.push({
    kind: "summary",
    background: storyPalette.cobalt,
    text: storyWhite,
    rangeLabel: options.summaryLabel ?? storySummaryLabel(range),
    shareLabel: storyShareLabel(range),
    topArtist: topArtist?.name ?? null,
    topSong: topTrack?.name ?? null,
    plays: totals.listens,
    hours: listeningHours(totals.listeningMs),
    streak: insights.streak.current,
  });

  return cards;
}
