import type { Schema } from "effect";

import { isAppPath, isDevPath, routeKey } from "./routes";

export const siteUrl = "https://spotistats.otbeaumont.me";

export const siteName = "Spotistats";

export const siteTitle =
  "Spotistats — Spotify listening stats, history & backup";

export const siteDescription =
  "Spotistats is a free Spotify stats app that keeps your listening history, shows your top artists and streaks, and lets you export your playlists and play data.";

/**
 * Bump when the card's layout changes without its copy changing.
 *
 * The site card is served `immutable` for a year, so its URL has to change
 * whenever the drawing does. The copy is hashed below, and this constant
 * covers everything a hash of the text cannot see: spacing, sizes, colours.
 */
const ogCardTemplateVersion = 1;

const ogCardCopy = [
  "Your listening,",
  "kept and explained.",
  "Every play you have ever made, in one place you own. Weekly numbers, a story every month, and a transfer that moves your playlists between services.",
  "1,734",
  "listens",
  "83.9h",
  "hours",
  "96",
  "artists",
  "12 days",
  "streak",
].join("|");

/** A stable, non-cryptographic 32-bit hash; a cache key, not a signature. */
const hashText = (input: string): string => {
  let hash = 0x811c9dc5;

  for (const byte of new TextEncoder().encode(input)) {
    hash ^= byte;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }

  return hash.toString(16).padStart(8, "0");
};

/** The `v` on the site card's URL; a new one busts every cached copy. */
export const ogCardVersion = hashText(`${ogCardTemplateVersion}|${ogCardCopy}`);

export const siteImage = `${siteUrl}/og.png?v=${ogCardVersion}`;

export const siteImageAlt =
  "Spotistats — your Spotify listening stats, history and backup, decoded.";

/** One listener's card, versioned by their profile's `summary_version`. */
export const profileImagePath = (
  username: string,
  summaryVersion: string,
): string => `/@${encodeURIComponent(username)}/og.png?v=${encodeURIComponent(summaryVersion)}`;

export const profileImage = (
  username: string,
  summaryVersion: string,
): string => `${siteUrl}${profileImagePath(username, summaryVersion)}`;

export const profileImageAlt = (displayName: string): string =>
  `${displayName}'s Spotistats listening card: totals and top artists.`;

export interface SiteFaq {
  readonly question: string;
  readonly answer: string;
}

export const siteFaq: readonly SiteFaq[] = [
  {
    question: "What is Spotistats?",
    answer:
      "Spotistats is a free web app that analyses your Spotify listening history and backs up your music. It shows your top artists and tracks, listening streaks, hourly patterns, and the shape of your year.",
  },
  {
    question: "How is this different from Spotify Wrapped?",
    answer:
      "Wrapped is a yearly recap from Spotify. Spotistats keeps a running history you can explore at any time, shows stats Spotify does not expose, and lets you export the data.",
  },
  {
    question: "How does Spotistats get my listening history?",
    answer:
      "You connect Spotify, then opt in to listening-stats sync. Spotistats stores the recently played tracks Spotify returns and builds your history server-side. You can disconnect or delete it from your account page.",
  },
  {
    question: "Can I export my Spotify data?",
    answer:
      "Yes. Export your playlists as CSV, or download every listen Spotistats stores as JSON or CSV from the account page.",
  },
  {
    question: "Is Spotistats free?",
    answer:
      "Yes. Spotistats is free, has no ads, and does not have a paid tier.",
  },
  {
    question: "Does Spotistats see my Spotify password?",
    answer:
      "No. Sign-in happens through Spotify OAuth. Spotistats never receives your Spotify password.",
  },
];

export const titleForPath = (path: string) => {
  if (path === "/" || path === "/login") return siteTitle;

  if (path.startsWith("/favourites/tracks"))
    return "Favourite Spotify tracks — Spotistats";

  if (path.startsWith("/favourites/albums"))
    return "Saved Spotify albums — Spotistats";

  if (path.startsWith("/export"))
    return "Export your Spotify data — Spotistats";

  if (path.startsWith("/account"))
    return "Spotify stats account — Spotistats";

  if (path.startsWith("/story")) return "Your listening story — Spotistats";

  if (path.startsWith("/discover")) return "Discover music — Spotistats";

  if (path.startsWith("/privacy")) return "Privacy policy — Spotistats";

  if (path.startsWith("/security")) return "Security policy — Spotistats";

  return "Spotistats — Your Spotify, decoded";
};

/**
 * The canonical URL for a path.
 *
 * Built from `siteUrl` rather than the current location, so the canonical tag
 * names the same host from any deployment. The legacy `spotistats.js.org` alias
 * redirects to this host at the edge, so it is never the URL search engines
 * index.
 */
export const canonicalUrl = (path: string, search = "") => `${siteUrl}${path}${search}`;

/** Routes reachable without a Spotify session: the sign-in screen and the policies. */
const publicPathSet = new Set(["/", "/login", "/privacy", "/security"].map(routeKey));

/**
 * Routes that are reachable without a Spotify session. `/` and `/login` are the
 * sign-in screen; `/privacy` and `/security` are the public policy pages.
 */
export const isPublicPath = (path: string) => publicPathSet.has(routeKey(path));

/** Public pages that are their own canonical URL rather than the home page. */
const contentPathSet = new Set(["/privacy", "/security"].map(routeKey));

/**
 * Public pages that are their own canonical URL rather than the home page.
 * The sign-in routes canonicalise to `/`; the policy pages stand alone.
 */
export const isContentPath = (path: string) => contentPathSet.has(routeKey(path));

/**
 * Whether a URL matches no route.
 *
 * A signed-out visitor to an unknown URL used to get the sign-in page, which
 * claimed every typo and dead link was a real page. The 404 is public too, so
 * it can say what happened without a session. This uses the same route list as
 * the router, so the server can answer 404 exactly when the client renders the
 * 404 page.
 */
export const isNotFoundPath = (path: string) => !isAppPath(path) && !isDevPath(path);

/** One node of the JSON-LD graph: JSON values the crawler can read. */
type JsonLdNode = Readonly<Record<string, Schema.Json>>;

/** Structured data for the public site. FAQ is only emitted for public pages. */
export function jsonLdFor(publicPage: boolean) {
  const graph: JsonLdNode[] = [
    {
      "@type": "WebSite",
      "@id": `${siteUrl}/#website`,
      url: `${siteUrl}/`,
      name: siteName,
      description: siteDescription,
      inLanguage: "en",
      publisher: {
        "@type": "Person",
        name: "Oscar Beaumont",
        url: "https://otbeaumont.me",
      },
    },
    {
      "@type": "WebApplication",
      "@id": `${siteUrl}/#webapp`,
      name: siteName,
      url: `${siteUrl}/`,
      description: siteDescription,
      applicationCategory: "MusicApplication",
      operatingSystem: "Web",
      browserRequirements: "Requires JavaScript",
      isAccessibleForFree: true,
      inLanguage: "en",
      offers: {
        "@type": "Offer",
        price: "0",
        priceCurrency: "USD",
      },
      creator: {
        "@type": "Person",
        name: "Oscar Beaumont",
        url: "https://otbeaumont.me",
      },
      sameAs: ["https://github.com/oscartbeaumont/spotistats"],
      screenshot: siteImage,
      featureList: [
        "Spotify listening history",
        "Top artists and tracks",
        "Listening streaks and hourly patterns",
        "Playlist export",
        "Listening-data export",
      ],
    },
  ];

  if (publicPage) {
    graph.push({
      "@type": "FAQPage",
      "@id": `${siteUrl}/#faq`,
      mainEntity: siteFaq.map((item) => ({
        "@type": "Question",
        name: item.question,
        acceptedAnswer: {
          "@type": "Answer",
          text: item.answer,
        },
      })),
    });
  }

  return {
    "@context": "https://schema.org",
    "@graph": graph,
  };
}
