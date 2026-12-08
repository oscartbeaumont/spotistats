import type { Schema } from "effect";

import {
  isAppPath,
  isDevPath,
  isPublicPath,
  matchedRoute,
  redirectFor,
  routeKey,
} from "./routes";

export { isPublicPath };

export const siteUrl = "https://spotistats.otbeaumont.me";

export const siteName = "Spotistats";

export const siteTitle =
  "Spotistats — your listening, kept and explained";

export const siteDescription =
  "Spotistats keeps your listening history across Spotify, Apple Music, YouTube Music, Last.fm and SoundCloud: weekly stats, a story every month, and transfers that move your playlists between services.";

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
  "Spotistats — your listening history, stats and backup, decoded.";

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
      "Spotistats is a free web app that keeps your listening history, then turns it into weekly stats, a monthly story, top artists and tracks, and a library you can export. It works across Spotify, Apple Music, YouTube Music, Last.fm and SoundCloud.",
  },
  {
    question: "How is this different from Spotify Wrapped?",
    answer:
      "Wrapped is a yearly recap from one service. Spotistats keeps a running history you can explore at any time, merges plays from every service you connect, and lets you export the data.",
  },
  {
    question: "How does Spotistats get my listening history?",
    answer:
      "You connect a service, then opt in to history. Spotistats stores the normalised plays the service returns, or imports a file export for exact history, and builds your stats server-side. You can pause sync, disconnect or delete the history at any time.",
  },
  {
    question: "Can I export my listening data?",
    answer:
      "Yes. Export every play as CSV or JSON, back up a library as an archive, or download your playlists. Nothing is held back.",
  },
  {
    question: "Can I move my library to another service?",
    answer:
      "Yes. Spotistats matches tracks, playlists, liked songs, saved albums and followed artists between services, lets you review the uncertain matches, then writes them to the target service.",
  },
  {
    question: "Is Spotistats free?",
    answer:
      "Yes. Spotistats is free, has no ads, is open source, and does not have a paid tier.",
  },
  {
    question: "Does Spotistats see my password?",
    answer:
      "No. Sign-in happens through each service's OAuth flow. Spotistats never receives your password.",
  },
];

export const titleForPath = (path: string) => {
  const route = matchedRoute(path);

  if (route === "/" || route === "/signin") return siteTitle;

  if (route === "/top/tracks") return "Top tracks — Spotistats";

  if (route === "/top/artists") return "Top artists — Spotistats";

  if (route === "/top/albums") return "Top albums — Spotistats";

  if (route === "/library") return "Library — Spotistats";

  if (route === "/library/transfer") return "Start a transfer — Spotistats";

  if (route === "/library/jobs/:id") return "Job progress — Spotistats";

  if (route === "/settings" || route === "/settings/profile")
    return "Settings — Spotistats";

  if (route === "/settings/connections")
    return "Connected services — Spotistats";

  if (route === "/settings/connections/merge")
    return "Merge accounts — Spotistats";

  if (route === "/settings/data") return "Your data — Spotistats";

  if (route === "/story") return "Your listening story — Spotistats";

  if (route === "/terms") return "Terms of service — Spotistats";

  if (route === "/privacy") return "Privacy policy — Spotistats";

  if (route === "/security") return "Security policy — Spotistats";

  if (route === "/@:username") return "A Spotistats profile";

  return "Spotistats — your listening, kept and explained";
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

/**
 * Pages that are their own canonical URL rather than the home page: the
 * policies, the story, and a public profile. The sign-in screen and the app
 * canonicalise to `/`.
 */
const contentPathSet = new Set(
  ["/privacy", "/security", "/terms", "/story", "/@:username"].map(routeKey),
);

export const isContentPath = (path: string) => {
  const route = matchedRoute(path);

  return route !== null && contentPathSet.has(routeKey(route));
};

/**
 * Whether a URL matches no route.
 *
 * A signed-out visitor to an unknown URL used to get the sign-in page, which
 * claimed every typo and dead link was a real page. The 404 is public too, so
 * it can say what happened without a session. This uses the same route list as
 * the router, so the server can answer 404 exactly when the client renders the
 * 404 page.
 */
export const isNotFoundPath = (path: string) =>
  !isAppPath(path) && !isDevPath(path) && redirectFor(path) === null;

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
        "Listening history across five music services",
        "Weekly stats and a monthly listening story",
        "Top artists, tracks and albums",
        "Playlist and library transfers between services",
        "Playlist, archive and listening-data export",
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
