/** The one URL a crawler asks for; kept here so the route and tests agree. */
export const sitemapPath = "/sitemap.xml";

/**
 * A day of browser caching and a day of edge caching is enough for a list that
 * changes when a profile is published, not when a listen lands.
 */
export const sitemapCacheControl =
  "public, max-age=3600, s-maxage=86400, stale-while-revalidate=86400";

/**
 * The public pages with content that does not come from the database, in the
 * order a crawler should find them. \`/signin\` is included because it answers a
 * branded search; the policies are included because they are public content.
 */
export const staticSitemapPaths = [
  "/",
  "/signin",
  "/privacy",
  "/security",
  "/terms",
] as const;

/**
 * The date the static pages last changed. Bump it when their copy changes;
 * a profile carries its own \`updatedAt\` instead.
 */
export const staticSitemapLastModified = "2026-12-09";

/** A single sitemap stays well under the 50,000-URL protocol limit. */
export const sitemapProfileLimit = 5_000;

/** One published profile, as the sitemap needs it. */
export interface SitemapProfile {
  readonly username: string;
  readonly updatedAt: number;
}

export interface SitemapDependencies {
  /** The canonical origin, without a trailing slash. */
  readonly origin: string;
  /** Whether \`feature-public-profiles\` is on for an anonymous visitor. */
  readonly publicProfilesEnabled: () => Promise<boolean>;
  readonly listPublicProfiles: () => Promise<readonly SitemapProfile[]>;
}

const escapeXml = (value: string): string =>
  value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");

/** A profile's date as the \`YYYY-MM-DD\` a sitemap accepts. */
const isoDate = (epochMs: number): string =>
  new Date(epochMs).toISOString().slice(0, 10);

const oneEntry = (loc: string, lastmod: string): string =>
  `  <url>\n    <loc>${escapeXml(loc)}</loc>\n    <lastmod>${lastmod}</lastmod>\n  </url>`;

/**
 * The sitemap document.
 *
 * Static pages come first, then the published profiles when the caller passed
 * them. Rendering is separate from the HTTP response so a test can assert the
 * XML without a Worker.
 */
export function renderSitemap(
  origin: string,
  profiles: readonly SitemapProfile[] = [],
): string {
  const base = origin.replace(/\/$/, "");
  const entries = [
    ...staticSitemapPaths.map((path) => ({
      loc: `${base}${path}`,
      lastmod: staticSitemapLastModified,
    })),
    ...profiles.map((profile) => ({
      loc: `${base}/@${encodeURIComponent(profile.username)}`,
      lastmod: isoDate(profile.updatedAt),
    })),
  ];

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    ...entries.map((entry) => oneEntry(entry.loc, entry.lastmod)),
    "</urlset>",
    "",
  ].join("\n");
}

/**
 * The \`/sitemap.xml\` handler.
 *
 * A profile lookup failure must not take the sitemap down: the static pages
 * still answer, and the next crawl tries again. A disabled profile feature
 * skips the lookup entirely, so a pre-launch sitemap does not point at 404s.
 */
export const createSitemapHandler =
  (deps: SitemapDependencies) =>
  async (request: Request): Promise<Response | null> => {
    const { pathname } = new URL(request.url);

    if (pathname !== sitemapPath) return null;

    const method = request.method.toUpperCase();

    if (method !== "GET" && method !== "HEAD") {
      return new Response("Method Not Allowed", {
        status: 405,
        headers: { allow: "GET, HEAD", "cache-control": "no-store" },
      });
    }

    let profiles: readonly SitemapProfile[] = [];

    try {
      if (await deps.publicProfilesEnabled()) {
        profiles = await deps.listPublicProfiles();
      }
    } catch (cause) {
      console.error("Sitemap profile lookup failed", cause);
    }

    const xml = renderSitemap(deps.origin, profiles);

    return new Response(method === "HEAD" ? null : xml, {
      status: 200,
      headers: {
        "content-type": "application/xml; charset=utf-8",
        "cache-control": sitemapCacheControl,
      },
    });
  };