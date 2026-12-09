import type {
  PublicProfile,
  PublicProfileSummary,
  PublicSummaryPeriod,
} from "~/api";

import { profileImage, profileImageAlt, siteUrl } from "./seo";

/**
 * Pure copy and formatting for the public profile page (T34).
 *
 * The page is server-rendered and also hydrated, so everything that turns a
 * stored view into text lives here: both renders call the same functions, and
 * the wording rules are testable without a DOM.
 */

/** `/@name`, with the name encoded for a URL. */
export const profilePath = (username: string): string =>
  `/@${encodeURIComponent(username)}`;

/** The period chip, as the design writes it on desktop. */
const periodLabels: Readonly<Record<PublicSummaryPeriod, string>> = {
  "30d": "Last 30 days",
  "6m": "Last 6 months",
  "1y": "Last year",
  all: "All time",
};

export const profilePeriodLabel = (period: PublicSummaryPeriod): string =>
  periodLabels[period];

/** The phone chip: the period is inferable without the "Last". */
const shortPeriodLabels: Readonly<Record<PublicSummaryPeriod, string>> = {
  "30d": "30 days",
  "6m": "6 months",
  "1y": "1 year",
  all: "All time",
};

export const profilePeriodShortLabel = (period: PublicSummaryPeriod): string =>
  shortPeriodLabels[period];

/** The switcher's options, showing only the periods the owner enabled. */
export const profilePeriodChoices = (
  periods: readonly PublicSummaryPeriod[],
): ReadonlyArray<{ value: PublicSummaryPeriod; label: string }> =>
  periods.map((value) => ({ value, label: profilePeriodShortLabel(value) }));

/** The default period's block, for a snapshot written before `summaries`. */
const defaultProfileSummary = (view: PublicProfile): PublicProfileSummary => ({
  period: view.period,
  totals: view.totals,
  topArtists: view.topArtists,
  topTracks: view.topTracks,
});

/**
 * The numbers for one period of a public profile.
 *
 * `summaries` carries every enabled period so the viewer can switch without a
 * request. An older snapshot (or a test fixture) has no summaries and only the
 * default fields, which are exactly the first period's numbers; that fallback
 * keeps those pages readable instead of blank.
 */
export function profileSummaryFor(
  view: PublicProfile,
  period: PublicSummaryPeriod,
): PublicProfileSummary {
  const summary =
    view.summaries.find((candidate) => candidate.period === period) ??
    view.summaries[0];

  return summary ?? defaultProfileSummary(view);
}

/** `83.9`: one decimal, as on the share card and the profile tile. */
export const profileHours = (listeningMs: number): string =>
  (Math.max(0, listeningMs) / 3_600_000).toFixed(1);

/** `1,734`: grouping is part of the design. */
export const profileListens = (listens: number): string =>
  new Intl.NumberFormat("en-US").format(Math.max(0, Math.round(listens)));

/**
 * "Updated 2 minutes ago", from the moment the summary was last read.
 *
 * The page is cached for minutes, so a stale phrase is expected; it still
 * counts from the read rather than from the request, which is the honest
 * answer for a cached page.
 */
export function profileUpdatedLabel(updatedAt: number, now: number): string {
  const seconds = Math.max(0, Math.round((now - updatedAt) / 1000));

  if (seconds < 45) return "just now";

  const minutes = Math.round(seconds / 60);

  if (minutes < 60) return `${minutes} minute${minutes === 1 ? "" : "s"} ago`;

  const hours = Math.round(minutes / 60);

  if (hours < 24) return `${hours} hour${hours === 1 ? "" : "s"} ago`;

  const days = Math.round(hours / 24);

  return `${days} day${days === 1 ? "" : "s"} ago`;
}

/**
 * The meta description (T34).
 *
 * It may only mention a block the owner publishes: a hidden section must not
 * leak into a search result or a social card. The totals template is the one
 * the task specifies.
 */
export function profileDescription(view: PublicProfile): string {
  if (view.totals !== null) {
    const hours = profileHours(view.totals.listeningMs);
    const listens = profileListens(view.totals.listens);
    const lists =
      view.topArtists !== null
        ? "top artists"
        : view.topTracks !== null
          ? "top tracks"
          : null;

    return lists === null
      ? `${hours} hours and ${listens} plays, updated live.`
      : `${hours} hours, ${listens} plays and ${lists}, updated live.`;
  }

  if (view.topArtists !== null && view.topTracks !== null) {
    return "Top artists and top tracks on Spotistats, updated live.";
  }

  if (view.topArtists !== null) {
    return "Top artists on Spotistats, updated live.";
  }

  if (view.topTracks !== null) {
    return "Top tracks on Spotistats, updated live.";
  }

  return `${view.displayName} on Spotistats.`;
}

/** Everything the page's meta tags need, in one place. */
export const profileSeo = (view: PublicProfile) => ({
  // The username keeps two owners who share a display name from producing the
  // same title, and names the page's subject in a search result.
  title: `${view.displayName} (@${view.username}) — Spotistats listening stats`,
  description: profileDescription(view),
  image: profileImage(view.username, view.summaryVersion),
  imageAlt: profileImageAlt(view.displayName),
  canonical: `${siteUrl}${profilePath(view.username)}`,
});
