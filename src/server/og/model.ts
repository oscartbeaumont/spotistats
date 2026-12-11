import type { PublicSummaryPeriod } from "~/api";

/**
 * The content of a share card, separate from how it is drawn.
 *
 * Satori needs a tree of plain objects; keeping the numbers, labels and the
 * fitted display name in a plain model means the formatting rules (thousands
 * separators, hour rounding, long-name fitting) are testable without wasm.
 */

/** The totals block of a user card, once the owner's settings allow it. */
export interface CardTotals {
  readonly listens: number;
  readonly listeningMs: number;
  readonly artists: number;
  readonly streak: number;
}

export interface CardArtist {
  readonly name: string;
  readonly listens: number;
}

/** Everything `/@username/og.png` and `/api/me/card.png` draw. */
export interface UserCard {
  readonly displayName: string;
  /**
   * The picture drawn beside the name, already a Satori-safe `src` (a data
   * URL in production). Null falls back to the display name's initials.
   */
  readonly avatarUrl: string | null;
  /** Absent only for a signed-in account that has not claimed a name. */
  readonly username: string | null;
  readonly period: PublicSummaryPeriod;
  /** Null when the owner hid totals; the block then does not render at all. */
  readonly totals: CardTotals | null;
  /** Null when the owner hid top artists. */
  readonly topArtists: readonly CardArtist[] | null;
}

/**
 * A tile on the site card. The numbers are illustrative: the default card is
 * the same file for everyone and must not imply it is someone's real history.
 */
export interface SiteTile {
  readonly tone: "cobalt" | "coral" | "lilac" | "butter";
  readonly value: string;
  readonly label: string;
}

export interface SiteCard {
  readonly headline: readonly [string, string];
  readonly body: string;
  readonly tiles: readonly SiteTile[];
}

/** The site card matches the P0.1 reference frame exactly. */
export const siteCard: SiteCard = {
  headline: ["Keep a full history", "of your listening."],
  body: "Every play you have ever made, in one place you own. Weekly numbers, a Rewind for any period, and a library you can export.",
  tiles: [
    { tone: "cobalt", value: "1,734", label: "listens" },
    { tone: "coral", value: "83.9h", label: "hours" },
    { tone: "lilac", value: "96", label: "artists" },
    { tone: "butter", value: "12 days", label: "streak" },
  ],
};

const periodLabels: Readonly<Record<PublicSummaryPeriod, string>> = {
  "30d": "last 30 days",
  "6m": "last 6 months",
  "1y": "last year",
  all: "all time",
};

export const periodLabel = (period: PublicSummaryPeriod): string =>
  periodLabels[period];

/** `1,734` — the grouping is part of the reference card. */
export const formatListens = (listens: number): string =>
  new Intl.NumberFormat("en-US").format(Math.max(0, Math.round(listens)));

/**
 * Hours with one decimal, as on the reference card (`83.9h`).
 *
 * A whole number of hours keeps its `.0` on purpose: the site and profile
 * cards always show the same shape, and `84h` next to `83.9h` reads as a
 * different measurement.
 */
export const formatHours = (listeningMs: number): string =>
  `${(Math.max(0, listeningMs) / 3_600_000).toFixed(1)}h`;

/** The avatar fallback: at most two initials, uppercase, from the display name. */
export const initials = (displayName: string): string => {
  const words = displayName
    .trim()
    .split(/\s+/u)
    .filter((word) => word.length > 0);

  const first = words[0]?.[0] ?? "";
  const last = words.length > 1 ? (words.at(-1)?.[0] ?? "") : "";

  return `${first}${last}`.toLocaleUpperCase("en-US") || "?";
};

/**
 * A width estimate for one line of Schibsted Grotesk at `fontSize`.
 *
 * Satori does not expose its text measurement, so the fitter uses the same
 * kind of approximation the design tool does: a per-character advance table
 * scaled by the size. It deliberately over-estimates, so a name that fits
 * here is certain to fit on the card.
 */
const advance = (character: string): number => {
  if (character === " ") return 0.24;
  if ("iljtfr.,:;'!|·".includes(character)) return 0.3;
  if (character === "m" || character === "w") return 0.8;
  if (character === "M" || character === "W" || character === "@") return 0.86;
  if (character >= "A" && character <= "Z") return 0.6;
  if (character >= "0" && character <= "9") return 0.56;
  return 0.46;
};

export const estimateWidth = (text: string, fontSize: number): number =>
  [...text].reduce((width, character) => width + advance(character), 0) *
  fontSize;

/** The most a display name may occupy before the top-artists card begins. */
export const displayNameMaxWidth = 660;

/** Sizes tried from largest to smallest before the name is ellipsised. */
export const displayNameSizes = [68, 60, 52, 44] as const;

export interface FittedName {
  readonly text: string;
  readonly fontSize: number;
}

/**
 * Fits a display name on one line: the largest size that measures inside the
 * column, then a smaller size, then an ellipsis at the smallest size. A name
 * is never wrapped, because a second line would collide with the stats.
 */
export const fitDisplayName = (
  displayName: string,
  maxWidth: number = displayNameMaxWidth,
): FittedName => {
  for (const fontSize of displayNameSizes) {
    if (estimateWidth(displayName, fontSize) <= maxWidth) {
      return { text: displayName, fontSize };
    }
  }

  const fontSize = displayNameSizes.at(-1) ?? 44;
  const characters = [...displayName];
  const ellipsis = "…";

  while (
    characters.length > 0 &&
    estimateWidth(`${characters.join("")}${ellipsis}`, fontSize) > maxWidth
  ) {
    characters.pop();
  }

  return {
    text: `${characters.join("").trimEnd()}${ellipsis}`,
    fontSize,
  };
};

/** Up to four artist names for the line under the totals. */
export const artistLine = (artists: readonly CardArtist[]): string =>
  artists
    .slice(0, 4)
    .map((artist) => artist.name)
    .join(" · ");
