import type { StatsRange } from "~/api";

import { DAY_MS, listeningHours } from "./insights";

/**
 * The overview's range vocabulary and the small maths its headline, tiles and
 * charts share. Kept pure so the awkward cases (a first period with nothing
 * before it, a streak broken yesterday, an all-time read with no comparison)
 * are testable without a browser.
 */

export interface OverviewRangeOption {
  readonly value: StatsRange;
  readonly label: string;
}

/** DESIGN.md's range control, in the order the reference draws it. */
export const overviewRanges: ReadonlyArray<OverviewRangeOption> = [
  { value: "7d", label: "Week" },
  { value: "30d", label: "30 days" },
  { value: "6m", label: "6 months" },
  { value: "1y", label: "Year" },
  { value: "all", label: "All time" },
  { value: "custom", label: "Custom" },
];

/**
 * The noun a sentence can put after "this": "this week", "this month", but
 * "over six months" and "in total" for the ranges where "this" does not read.
 */
export function periodWord(range: StatsRange): string {
  switch (range) {
    case "7d":
      return "week";
    case "30d":
      return "month";
    case "6m":
      return "six months";
    case "1y":
      return "year";
    case "all":
      return "all time";
    case "custom":
      return "period";
  }
}

/** The whole adverbial phrase a headline needs, like `this month`. */
export function periodPhrase(range: StatsRange): string {
  switch (range) {
    case "6m":
      return "over six months";
    case "all":
      return "in total";
    case "custom":
      return "in this range";
    default:
      return `this ${periodWord(range)}`;
  }
}

/** The sentence's noun form for comparisons: "A louder month than the last". */
export function comparisonNoun(range: StatsRange): string {
  switch (range) {
    case "6m":
      return "six months";
    case "all":
      return "all-time run";
    case "custom":
      return "period";
    default:
      return periodWord(range);
  }
}

/** Hours with one decimal below a hundred, whole numbers above it. */
export function formatHours(ms: number): string {
  const hours = listeningHours(ms);

  return hours >= 100 ? Math.round(hours).toLocaleString() : hours.toFixed(1);
}

/**
 * The change from one period to the next, as a percentage, or null when there
 * is no comparable period (all time) or the previous one was empty.
 */
export function percentChange(
  current: number,
  previous: number | null | undefined,
): number | null {
  if (previous === null || previous === undefined || previous <= 0) return null;

  return ((current - previous) / previous) * 100;
}

/**
 * The average length of one play, in whole minutes. This is the tile's
 * "N m per track": the reference divides listening time by plays, not by
 * distinct tracks, so it describes a track's usual length rather than
 * dividing by the smaller number of unique tracks.
 */
export function averagePlayMinutes(
  listeningMs: number,
  listens: number,
): number | null {
  if (listeningMs <= 0 || listens <= 0) return null;

  return Math.max(1, Math.round(listeningMs / listens / 60_000));
}

/** Index of the hour with the most listens, or null when nothing played. */
export function peakHour(hours: ReadonlyArray<number>): number | null {
  let best: number | null = null;

  for (const [index, value] of hours.entries()) {
    if (value > 0 && (best === null || value > (hours[best] ?? 0))) best = index;
  }

  return best;
}

/** A clock label that reads well inside a sentence: "noon", "3pm", "11pm". */
export function hourWord(hour: number): string {
  const value = ((hour % 24) + 24) % 24;

  if (value === 12) return "noon";
  if (value === 0) return "midnight";

  return `${value % 12 === 0 ? 12 : value % 12}${value < 12 ? "am" : "pm"}`;
}

/** The first artist of a top list, or null when the period has none. */
export function topArtistName(
  artists: ReadonlyArray<{ readonly name: string }>,
): string | null {
  return artists[0]?.name ?? null;
}

/**
 * The first day of the current streak, from the dense trend buckets.
 *
 * A streak survives a day that has not been listened to yet, so a trailing run
 * of plays that ends at the final bucket is the current one. Months are not
 * days, so a monthly trend answers null and the tile keeps its generic label.
 */
export function streakStart(
  trend: ReadonlyArray<{ readonly listens: number }>,
  unit: "day" | "month",
): number | null {
  if (unit !== "day" || trend.length === 0) return null;

  let index = trend.length - 1;

  if ((trend[index]?.listens ?? 0) === 0) return null;

  while (index > 0 && (trend[index - 1]?.listens ?? 0) > 0) index -= 1;

  return index;
}

/**
 * The streak tile's sparkline: each day's run of consecutive listening days.
 * A bar rises while a streak grows and drops to zero on a silent day, which is
 * the shape the tile's number describes.
 */
export function streakSeries(
  trend: ReadonlyArray<{ readonly listens: number }>,
  unit: "day" | "month",
): number[] {
  if (unit !== "day") return [];

  let run = 0;

  return trend.map((bucket) => {
    run = bucket.listens > 0 ? run + 1 : 0;

    return run;
  });
}

/** The previous period's day count, for "compared with the previous 30 days". */
export function previousPeriodLabel(
  previous: { readonly fromMs: number; readonly toMs: number } | undefined,
): string | null {
  if (previous === undefined) return null;

  // Rounded rather than floored: the window starts and ends at instants, so
  // its length is fractional, and a 30-day range must say "30 days".
  const days = Math.max(
    1,
    Math.round((previous.toMs - previous.fromMs + 1) / DAY_MS),
  );

  return `compared with the previous ${days} day${days === 1 ? "" : "s"}`;
}
