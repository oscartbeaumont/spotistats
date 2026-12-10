import type { StatsRange } from "~/api";

import { DAY_MS, listeningHours } from "./insights";
import { isoDayFromNumber, isoDayNumber } from "./weeks";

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
 * The fixed windows the segmented control shows. Custom sits beside them as
 * its own button, because choosing it opens an editor rather than a period.
 */
export const overviewPresetRanges: ReadonlyArray<OverviewRangeOption> =
  overviewRanges.filter((option) => option.value !== "custom");

/** The overview's default range, and the one a clean URL leaves out. */
export const defaultOverviewRange: StatsRange = "30d";

/** The `range` query value, validated; anything else is the default month. */
export function overviewRangeFromParam(value: unknown): StatsRange {
  switch (value) {
    case "7d":
    case "30d":
    case "6m":
    case "1y":
    case "all":
    case "custom":
      return value;
    default:
      return defaultOverviewRange;
  }
}

/** An ISO `YYYY-MM-DD` day, or `undefined` when it is not a real date. */
export function isoDayParam(value: unknown): string | undefined {
  if (typeof value !== "string" || isoDayNumber(value) === null) {
    return undefined;
  }

  return value;
}

/** Moves an ISO day by a whole number of days, across months and years. */
export function shiftIsoDay(day: string, days: number): string {
  const number = isoDayNumber(day);

  return number === null ? day : isoDayFromNumber(number + days);
}

export interface OverviewDateRange {
  readonly from: string;
  readonly to: string;
}

/**
 * The custom range the URL names, with the last 30 days as its fallback.
 *
 * Both ends are optional in the query string so a half-written link still
 * opens something useful. A reversed pair is read as the same window in
 * order, which is what the date picker would have prevented at entry.
 */
export function customRangeFromParams(
  from: unknown,
  to: unknown,
  today: string,
): OverviewDateRange {
  const end = isoDayParam(to) ?? isoDayParam(today) ?? "1970-01-01";
  const start = isoDayParam(from) ?? shiftIsoDay(end, -29);

  return start <= end ? { from: start, to: end } : { from: end, to: start };
}

/** The custom window Custom opens on with no dates: the 30 days to today. */
export function defaultCustomRange(today: string): OverviewDateRange {
  return customRangeFromParams(undefined, undefined, today);
}

/** Days in a range, counting both ends; null when either end is not a day. */
export function customRangeDays(from: string, to: string): number | null {
  const start = isoDayNumber(from);
  const end = isoDayNumber(to);

  if (start === null || end === null) return null;

  return end - start + 1;
}

/**
 * The first month the custom calendar shows (`YYYY-MM`). With two months the
 * range's end sits in the right-hand grid, so the newest days are on screen
 * and the month before gives the start some room.
 */
export function customRangeMonth(to: string, months: number): string {
  return shiftIsoMonth(to.slice(0, 7), -Math.max(0, months - 1));
}

/** Moves a `YYYY-MM` month by whole months, across years. */
export function shiftIsoMonth(month: string, months: number): string {
  const year = Number(month.slice(0, 4));
  const index = Number(month.slice(5, 7)) - 1;

  if (!Number.isInteger(year) || !Number.isInteger(index)) return month;

  const total = year * 12 + index + months;

  return `${Math.floor(total / 12)}-${String((total % 12) + 1).padStart(2, "0")}`;
}

/** A draft range as the custom editor holds it, either end possibly unset. */
export interface CustomRangeDraft {
  readonly from: string | null;
  readonly to: string | null;
}

export type CustomRangeCheck =
  | { readonly ok: true; readonly range: OverviewDateRange }
  | { readonly ok: false; readonly message: string };

/**
 * Whether a draft can be applied, and if not, the one sentence that says why.
 *
 * Unlike `customRangeFromParams`, which repairs a hand-written URL, the
 * editor refuses a reversed pair: the person is still choosing, so telling
 * them beats silently swapping the ends they typed.
 */
export function checkCustomRange(
  draft: CustomRangeDraft,
  today: string,
): CustomRangeCheck {
  const from = isoDayParam(draft.from);
  const to = isoDayParam(draft.to);

  if (from === undefined && to === undefined) {
    return { ok: false, message: "Choose a start and an end date." };
  }
  if (from === undefined) return { ok: false, message: "Choose a start date." };
  if (to === undefined) return { ok: false, message: "Choose an end date." };
  if (to < from) {
    return { ok: false, message: "The end date is before the start date." };
  }
  if (isoDayParam(today) !== undefined && from > today) {
    return { ok: false, message: "The start date is in the future." };
  }

  return { ok: true, range: { from, to } };
}

const formatIsoDay = (
  day: string,
  options: Intl.DateTimeFormatOptions,
  locale: string | undefined,
): string => {
  const number = isoDayNumber(day);

  if (number === null) return day;

  return new Date(number * DAY_MS).toLocaleDateString(locale, {
    ...options,
    timeZone: "UTC",
  });
};

/**
 * The committed custom range as the control shows it: "12 Nov – 9 Dec".
 *
 * The year only appears when it is not this year, or when the range crosses
 * one, so the common case stays short enough for a phone's control row.
 */
export function formatCustomRange(
  range: OverviewDateRange,
  today: string,
  locale?: string,
): string {
  const startYear = range.from.slice(0, 4);
  const endYear = range.to.slice(0, 4);
  const short = { day: "numeric", month: "short" } as const;
  const long = { day: "numeric", month: "short", year: "numeric" } as const;

  if (startYear !== endYear) {
    return `${formatIsoDay(range.from, long, locale)} – ${formatIsoDay(range.to, long, locale)}`;
  }

  const current = startYear === today.slice(0, 4);
  const end = formatIsoDay(range.to, current ? short : long, locale);

  if (range.from === range.to) return end;

  return `${formatIsoDay(range.from, short, locale)} – ${end}`;
}

/** The same range written out for a screen reader: "12 November 2026 to 9 December 2026". */
export function describeCustomRange(
  range: OverviewDateRange,
  locale?: string,
): string {
  const long = { day: "numeric", month: "long", year: "numeric" } as const;

  if (range.from === range.to) return formatIsoDay(range.from, long, locale);

  return `${formatIsoDay(range.from, long, locale)} to ${formatIsoDay(range.to, long, locale)}`;
}

export interface OverviewRangeState {
  readonly range: StatsRange;
  readonly from?: string | undefined;
  readonly to?: string | undefined;
  /** The selected week, only meaningful for `7d`; the newest is the default. */
  readonly week?: string | undefined;
}

/** The query entries the overview may write; every one is optional. */
export interface OverviewSearchParams {
  readonly [key: string]: string | undefined;
  readonly range?: string | undefined;
  readonly from?: string | undefined;
  readonly to?: string | undefined;
  readonly week?: string | undefined;
}

/**
 * The query string the overview writes for a range, with its defaults left out.
 *
 * The default 30-day view is a clean `/overview`, and the newest week needs no
 * `week` value. Custom dates only travel with the custom range, so switching
 * back to a preset removes them rather than leaving a stale window behind.
 */
export function overviewSearchParams(
  state: OverviewRangeState,
): OverviewSearchParams {
  if (state.range === "30d") {
    return { range: undefined, from: undefined, to: undefined, week: undefined };
  }

  if (state.range === "custom") {
    return {
      range: "custom",
      from: isoDayParam(state.from),
      to: isoDayParam(state.to),
      week: undefined,
    };
  }

  if (state.range === "7d") {
    return {
      range: "7d",
      from: undefined,
      to: undefined,
      week: isoDayParam(state.week),
    };
  }

  return {
    range: state.range,
    from: undefined,
    to: undefined,
    week: undefined,
  };
}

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

/** The sentence's noun form for comparisons: "More plays than the previous month". */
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
