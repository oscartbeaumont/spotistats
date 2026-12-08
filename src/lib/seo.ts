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

/**
 * The home page's title.
 *
 * It leads with the brand and then says what the product does, because the
 * landing page is what has to rank for "Spotify listening stats" and similar
 * searches. The tagline lives in the hero and the description instead.
 */
export const siteTitle = "Spotistats — Spotify listening stats, history & backup";

export const siteDescription =
  "Keep your Spotify listening history, see weekly stats and your top artists, then export a library you own. Free, open source and private.";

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
  "Every play you have ever made, in one place you own. Weekly numbers, a story every month, and a library you can export.",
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
  "Spotistats dashboard with weekly listens, a listening streak, top artists and a now-playing card.";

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

/** One question and answer, rendered on the landing page and in JSON-LD. */
export interface SiteFaq {
  readonly question: string;
  readonly answer: string;
}

/**
 * The questions people actually ask before signing up.
 *
 * The landing page renders this list as a visible section and the same array
 * becomes the FAQPage node, so the structured data can never describe an
 * answer a visitor cannot read. Everything here has to be true of the build
 * that ships: Spotify is the live service, and the other services and the
 * transfer feature are described as coming soon until their flags are on.
 */
export const siteFaq: readonly SiteFaq[] = [
  {
    question: "How do I see my Spotify stats?",
    answer:
      "Sign in with Spotify at spotistats.otbeaumont.me/signin. Spotistats reads the plays your account can access and turns them into weekly and all-time totals, top artists, top tracks and top albums. Turn on history to keep every play from then on.",
  },
  {
    question: "What is Spotistats?",
    answer:
      "Spotistats is a free, open-source web app that keeps your listening history and turns it into stats, a monthly listening story and a library you can export. Spotify is the service available today.",
  },
  {
    question: "Does Spotistats work with Apple Music, YouTube Music, Last.fm or SoundCloud?",
    answer:
      "Not yet. Spotify is the only service available today. Apple Music, YouTube Music, Last.fm and SoundCloud are coming soon.",
  },
  {
    question: "Can I transfer playlists from Spotify to Apple Music?",
    answer:
      "Not yet. Playlist and library transfer is in development and is not available today. When it launches, Spotistats will match tracks between services, let you review uncertain matches, then write the playlists to the target service.",
  },
  {
    question: "Can I back up my Spotify playlists and listening history?",
    answer:
      "Yes. Download your playlists, back up every playlist and saved track as an archive you can restore, or export every play as CSV or JSON.",
  },
  {
    question: "How is Spotistats different from a yearly recap?",
    answer:
      "A yearly recap is one review at the end of one year. Spotistats keeps a running history you can explore at any time, compares weeks and months, and lets you export the data whenever you want.",
  },
  {
    question: "Is Spotistats free?",
    answer:
      "Yes. Spotistats is free, has no ads, is open source and does not have a paid tier.",
  },
  {
    question: "Does Spotistats see my password?",
    answer:
      "No. Sign-in happens through the music service's OAuth flow. Spotistats never receives your password.",
  },
  {
    question: "Can I delete my data?",
    answer:
      "Yes. Settings → Data deletes your listening history, connections and account. Turning history off stops new plays from being stored.",
  },
];

/** One step of a visible or structured breadcrumb trail. */
export interface Breadcrumb {
  readonly name: string;
  readonly path: string;
}

/** Everything a page's head and structured data need. */
export interface PageMetadata {
  readonly title: string;
  readonly description: string;
  /** The canonical path, in the router's canonical case and with no slash. */
  readonly path: string;
  readonly indexable: boolean;
  readonly breadcrumbs: readonly Breadcrumb[];
}

const homeBreadcrumb: Breadcrumb = { name: "Home", path: "/" };

/** A static page's copy plus the trail back to the home page. */
const page = (
  title: string,
  description: string,
  breadcrumbs: readonly Breadcrumb[],
): Omit<PageMetadata, "path"> => ({
  title,
  description,
  indexable: true,
  breadcrumbs: [homeBreadcrumb, ...breadcrumbs],
});

const privatePage = (
  title: string,
  description: string,
): Omit<PageMetadata, "path"> => ({
  title,
  description,
  indexable: false,
  breadcrumbs: [],
});

/**
 * The copy for every route, keyed by the router's route name.
 *
 * Private app pages carry their own title and description too: they are
 * noindex, but a signed-in page still gets a useful browser tab, and keeping
 * the strings here proves no two pages share one.
 */
const pages = new Map<string, Omit<PageMetadata, "path">>([
  ["/", {
    title: siteTitle,
    description: siteDescription,
    indexable: true,
    breadcrumbs: [],
  }],
  ["/signin", page(
    "Sign in — Spotistats",
    "Sign in with Spotify to keep every play, see weekly listening stats, and export your history. A Spotistats account is created the first time you sign in.",
    [{ name: "Sign in", path: "/signin" }],
  )],
  ["/privacy", page(
    "Privacy policy — Spotistats",
    "What Spotistats stores, where it lives and how to delete it: account details, listening history, service tokens, analytics and imports, in plain language.",
    [{ name: "Privacy policy", path: "/privacy" }],
  )],
  ["/security", page(
    "Security — Spotistats",
    "How Spotistats protects your account: hashed session tokens, encrypted service credentials, single-use OAuth state and private per-account storage.",
    [{ name: "Security", path: "/security" }],
  )],
  ["/terms", page(
    "Terms of service — Spotistats",
    "The terms for using Spotistats, including your account, your data, acceptable use, availability and how to end the agreement.",
    [{ name: "Terms of service", path: "/terms" }],
  )],
  ["/top/tracks", privatePage(
    "Top tracks — Spotistats",
    "Your most-played tracks over a week, six months or all time, with play counts and listening time.",
  )],
  ["/top/artists", privatePage(
    "Top artists — Spotistats",
    "The artists you play most over a week, six months or all time, ranked by plays.",
  )],
  ["/top/albums", privatePage(
    "Top albums — Spotistats",
    "The albums you play most over a week, six months or all time, ranked by plays.",
  )],
  ["/library", privatePage(
    "Library — Spotistats",
    "Back up, restore, import and export your playlists and listening history.",
  )],
  ["/library/transfer", privatePage(
    "Start a transfer — Spotistats",
    "Move playlists, liked songs and followed artists between the services you connect.",
  )],
  ["/library/jobs/:id", privatePage(
    "Job progress — Spotistats",
    "The progress of a backup, import or transfer job.",
  )],
  ["/settings", privatePage(
    "Settings — Spotistats",
    "Your account, profile, connections, data and privacy settings.",
  )],
  ["/settings/profile", privatePage(
    "Profile settings — Spotistats",
    "Edit your display name, profile picture and public profile settings.",
  )],
  ["/settings/connections", privatePage(
    "Connected services — Spotistats",
    "Connect, pause or disconnect the music services Spotistats reads.",
  )],
  ["/settings/connections/merge", privatePage(
    "Merge accounts — Spotistats",
    "Move a second account's connections and history into the account you keep.",
  )],
  ["/settings/data", privatePage(
    "Your data — Spotistats",
    "Export or delete the listening history, connections and account Spotistats holds.",
  )],
  ["/story", privatePage(
    "Your listening story — Spotistats",
    "A full-screen recap of your listening: the months, artists and tracks that made your year.",
  )],
  ["/@:username", privatePage(
    "A Spotistats profile",
    "A shared Spotistats listening profile with totals, top artists and top tracks.",
  )],
]);

const notFound: Omit<PageMetadata, "path"> = {
  title: "Page not found — Spotistats",
  description:
    "This page does not exist. Head back to Spotistats to see your listening stats, or sign in with Spotify.",
  indexable: false,
  breadcrumbs: [],
};

/**
 * The canonical path for a URL.
 *
 * The router matches case-insensitively and tolerates one trailing slash, so
 * `/Privacy/` and `/privacy` render the same page. The canonical tag always
 * names the lowercase, slash-free form; a dynamic page keeps its value as
 * written, because an id or username is not the router's to rewrite.
 */
const canonicalPathFor = (path: string, route: string | null): string => {
  if (route === null) return "/";

  if (route.includes(":")) {
    return path.length > 1 && path.endsWith("/") && !path.endsWith("//")
      ? path.slice(0, -1)
      : path;
  }

  return routeKey(route);
};

/**
 * The title, description, canonical path and breadcrumbs for a URL.
 *
 * Unknown URLs get the 404's copy and never become indexable, even though the
 * layout renders the same shell for them.
 */
export function pageSeoFor(path: string): PageMetadata {
  const route = matchedRoute(path);
  const copy = (route === null ? undefined : pages.get(route)) ?? notFound;

  return {
    ...copy,
    path: canonicalPathFor(path, route),
  };
}

export const titleForPath = (path: string): string => pageSeoFor(path).title;

/**
 * The canonical URL for a path.
 *
 * Built from `siteUrl` rather than the current location, so the canonical tag
 * names the same host from any deployment. The legacy `spotistats.js.org` alias
 * redirects to this host at the edge, so it is never the URL search engines
 * index.
 */
export const canonicalUrl = (path: string, search = ""): string =>
  `${siteUrl}${path}${search}`;

/**
 * Pages with public content of their own: the policies, the story, and a
 * public profile. The sign-in screen is public but has no content to rank, so
 * it is not part of this set.
 */
const contentPathSet = new Set(
  ["/privacy", "/security", "/terms", "/story", "/@:username"].map(routeKey),
);

export const isContentPath = (path: string): boolean => {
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
export const isNotFoundPath = (path: string): boolean =>
  !isAppPath(path) && !isDevPath(path) && redirectFor(path) === null;

/** A public profile's facts for the ProfilePage node. */
export interface ProfileStructuredData {
  readonly username: string;
  readonly displayName: string;
  /** The publisher's own meta description for the profile. */
  readonly description: string;
  /** The profile's absolute canonical URL. */
  readonly canonical: string;
  /** The published avatar, or null when the owner hides it. */
  readonly avatarUrl: string | null;
  /** When the summary was last recomputed. */
  readonly updatedAt: number;
}

export interface JsonLdOptions {
  /** Emit FAQPage. Only pass true when the same questions are on the page. */
  readonly faq?: boolean;
  readonly breadcrumbs?: readonly Breadcrumb[];
  readonly profile?: ProfileStructuredData;
}

const organizationId = `${siteUrl}/#organization`;
const websiteId = `${siteUrl}/#website`;

const personNode = () => ({
  "@type": "Person",
  name: "Oscar Beaumont",
  url: "https://otbeaumont.me",
});

const organizationNode = () => ({
  "@type": "Organization",
  "@id": organizationId,
  name: siteName,
  url: `${siteUrl}/`,
  description: siteDescription,
  logo: {
    "@type": "ImageObject",
    url: `${siteUrl}/icon-512.png`,
    width: 512,
    height: 512,
  },
  founder: personNode(),
  sameAs: ["https://github.com/oscartbeaumont/spotistats"],
});

const websiteNode = () => ({
  "@type": "WebSite",
  "@id": websiteId,
  url: `${siteUrl}/`,
  name: siteName,
  description: siteDescription,
  inLanguage: "en",
  publisher: { "@id": organizationId },
});

const webApplicationNode = () => ({
  "@type": "WebApplication",
  "@id": `${siteUrl}/#webapp`,
  name: siteName,
  url: `${siteUrl}/`,
  description: siteDescription,
  applicationCategory: "MusicApplication",
  applicationSubCategory: "Listening statistics",
  operatingSystem: "Web",
  browserRequirements: "Requires JavaScript",
  isAccessibleForFree: true,
  inLanguage: "en",
  offers: {
    "@type": "Offer",
    price: "0",
    priceCurrency: "USD",
  },
  creator: personNode(),
  publisher: { "@id": organizationId },
  isPartOf: { "@id": websiteId },
  sameAs: ["https://github.com/oscartbeaumont/spotistats"],
  screenshot: siteImage,
  featureList: [
    "Spotify listening history",
    "Weekly stats and a monthly listening story",
    "Top artists, tracks and albums",
    "Playlist, archive and listening-history export",
  ],
});

const breadcrumbNode = (breadcrumbs: readonly Breadcrumb[]) => {
  const last = breadcrumbs.at(-1);

  return {
    "@type": "BreadcrumbList",
    "@id": `${siteUrl}${last?.path ?? "/"}#breadcrumb`,
    itemListElement: breadcrumbs.map((crumb, index) => ({
      "@type": "ListItem",
      position: index + 1,
      name: crumb.name,
      item: `${siteUrl}${crumb.path}`,
    })),
  };
};

const faqNode = () => ({
  "@type": "FAQPage",
  "@id": `${siteUrl}/#faq`,
  isPartOf: { "@id": websiteId },
  mainEntity: siteFaq.map((item) => ({
    "@type": "Question",
    name: item.question,
    acceptedAnswer: {
      "@type": "Answer",
      text: item.answer,
    },
  })),
});

/** The Person a ProfilePage is about, with the avatar only when published. */
const profilePerson = (profile: ProfileStructuredData) => {
  const base = {
    "@type": "Person",
    name: profile.displayName,
    alternateName: `@${profile.username}`,
    url: profile.canonical,
  };

  return profile.avatarUrl === null ? base : { ...base, image: profile.avatarUrl };
};

const profileNode = (profile: ProfileStructuredData) => ({
  "@type": "ProfilePage",
  "@id": `${profile.canonical}#profile`,
  url: profile.canonical,
  name: `${profile.displayName} on Spotistats`,
  description: profile.description,
  dateModified: new Date(profile.updatedAt).toISOString(),
  inLanguage: "en",
  isPartOf: { "@id": websiteId },
  mainEntity: profilePerson(profile),
});

/**
 * Structured data for the public site.
 *
 * The graph is the same on every public page, with the page's own breadcrumb
 * trail, its profile, and the FAQ appended only when the visitor can read the
 * questions on the page. Private pages emit none: the page is noindex, so the
 * markup would only add bytes.
 */
export function jsonLdFor(options: JsonLdOptions = {}) {
  const graph: Schema.Json[] = [
    organizationNode(),
    websiteNode(),
    webApplicationNode(),
  ];

  if (options.breadcrumbs !== undefined && options.breadcrumbs.length > 1) {
    graph.push(breadcrumbNode(options.breadcrumbs));
  }

  if (options.faq === true && siteFaq.length > 0) {
    graph.push(faqNode());
  }

  if (options.profile !== undefined) {
    graph.push(profileNode(options.profile));
  }

  return {
    "@context": "https://schema.org",
    "@graph": graph,
  };
}