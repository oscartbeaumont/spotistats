import type { StatsRange } from "~/api";

import {
  comparisonNoun,
  formatHours,
  hourWord,
  periodPhrase,
} from "./overview";

/**
 * The overview's sentence headline (T29).
 *
 * The templates are ordered from richest to plainest, and the first one that
 * both applies and fits three columns at 58px wins. The character cap is the
 * design's, not a layout accident: a longer sentence wraps under the range
 * control and pushes the tiles below the fold.
 */
export const headlineCharacterLimit = 60;

/** No plays at all, and no history being kept yet. */
export const noDataHeadline = "Your listening history starts here.";

/** The account is connected but every service has history switched off. */
export const historyOffHeadline =
  "Turn on history to see your month in numbers.";

export interface HeadlineInput {
  /** Listening time in milliseconds. */
  readonly listeningMs: number;
  readonly range: StatsRange;
  readonly topArtist: string | null;
  /** The busiest local hour, 0 to 23. */
  readonly peakHour: number | null;
  readonly listens: number;
  /** Change against the previous equal period, as a percentage. */
  readonly change: number | null;
}

const trimmed = (value: string) => value.trim();

/** Every candidate sentence, richest first, before the length filter. */
export function headlineCandidates(input: HeadlineInput): string[] {
  const hours = formatHours(input.listeningMs);
  const phrase = periodPhrase(input.range);
  const artist = input.topArtist;
  const candidates: string[] = [];

  // A play can arrive without a duration (an API that omits it); "0.0 hours"
  // would then describe missing data rather than listening, so the sentence
  // starts from the play count instead.
  if (input.listeningMs > 0) {
    if (artist !== null && input.peakHour !== null) {
      candidates.push(
        `${hours} hours of music ${phrase}, mostly ${artist} at ${hourWord(input.peakHour)}.`,
      );
    }

    if (artist !== null) {
      candidates.push(`${hours} hours of music ${phrase}, mostly ${artist}.`);
    } else {
      candidates.push(`${hours} hours of music ${phrase}.`);
    }
  }

  if (
    artist !== null &&
    input.change !== null &&
    Math.abs(input.change) >= 10
  ) {
    const louder = input.change > 0 ? "louder" : "quieter";
    candidates.push(
      `A ${louder} ${comparisonNoun(input.range)} than the last, and ${artist} led it.`,
    );
  }

  candidates.push(`${input.listens.toLocaleString()} plays ${phrase}.`);

  return candidates.map(trimmed);
}

/** The first applying candidate that fits, or the plain play count. */
export function headlineFor(input: HeadlineInput): string {
  const candidates = headlineCandidates(input);
  const fits = candidates.find(
    (candidate) => candidate.length <= headlineCharacterLimit,
  );

  // The play count is a single short clause; if even it does not fit, the
  // range's own name is still better than an overflowing headline.
  return fits ?? candidates.at(-1) ?? noDataHeadline;
}

/** Which empty-state sentence the page should show, or null when it has data. */
export function emptyHeadline(
  hasPlays: boolean,
  historyOn: boolean,
): string | null {
  if (hasPlays) return null;

  return historyOn ? noDataHeadline : historyOffHeadline;
}
