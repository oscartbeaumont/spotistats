import type { PublicProfileResolution } from "../profiles";
import type { UserCard } from "./model";

/**
 * The image routes: `GET /og.png`, `GET /@:username/og.png` and
 * `GET /api/me/card.png` (ARCHITECTURE §11).
 *
 * This module owns the HTTP shape only: which path is which card, when a
 * request is a 302 to the current version, and the cache headers. The caller
 * supplies the profile lookup, the signed-in lookup and the renderer, so the
 * routing rules run in a test without wasm or a session.
 */

export const siteCardPath = "/og.png";
export const meCardPath = "/api/me/card.png";

/** One year: the URL carries the render template's version (`?v=`). */
export const siteCardCacheControl = "public, max-age=31536000, immutable";

/**
 * An unversioned `/og.png` still answers with the current card, so a crawler
 * or a cached page that dropped the query string gets an image rather than a
 * redirect. It is cacheable, but only briefly: the versioned URL is the one
 * that can be pinned for a year.
 */
export const siteCardFallbackCacheControl =
  "public, max-age=300, s-maxage=86400, stale-while-revalidate=3600";

/** An image that matches its summary version never has to be re-rendered. */
export const profileCardCacheControl =
  "public, max-age=3600, s-maxage=86400, stale-while-revalidate=604800, immutable";

/**
 * A stale `v` is a pointer, not an image: it must not be cached, or a crawler
 * would keep the stale pointer long after a new render exists.
 */
export const versionRedirectCacheControl = "no-store";

/** A former name is a permanent move, but the page cache can be short. */
export const nameRedirectCacheControl =
  "public, max-age=60, s-maxage=300, stale-while-revalidate=3600";

/** A miss is never cached, so a name that goes private disappears at once. */
export const missCacheControl = "no-store";

/** The signed-in card follows them out of the cache, never in. */
export const privateCardCacheControl = "private, no-store";

const profileCardPattern = /^\/@([^/]+)\/og\.png$/;

/** The public card's path, versioned by the profile's `summary_version`. */
export const profileCardPath = (
  username: string,
  version?: string,
): string => {
  const path = `/@${encodeURIComponent(username)}/og.png`;

  return version === undefined
    ? path
    : `${path}?v=${encodeURIComponent(version)}`;
};

/** The version a request names, or null when it names none. */
export const requestedVersion = (url: URL): string | null =>
  url.searchParams.get("v");

/** The outcome of the signed-in lookup. */
export type MeCardOutcome =
  | { readonly _tag: "unauthorized" }
  | {
      readonly _tag: "card";
      readonly card: UserCard;
      /** The account id, so the caller can evaluate a flag for them. */
      readonly targetingKey: string;
    };

export interface OgRouteDependencies {
  /** The current site card version, also the `v` in `siteImage`. */
  readonly siteVersion: string;
  /** The site card's footer host, without a scheme. */
  readonly host: string;
  /**
   * `feature-public-profiles`, evaluated for the card's audience. A public
   * image is evaluated as `anonymous`; the signed-in card uses its account.
   */
  readonly publicProfilesEnabled: (targetingKey: string) => Promise<boolean>;
  readonly resolvePublic: (
    username: string,
  ) => Promise<PublicProfileResolution>;
  /** Null when the request has no valid session. */
  readonly meCard: (request: Request) => Promise<MeCardOutcome>;
  readonly renderSiteCard: () => Promise<Uint8Array<ArrayBuffer>>;
  readonly renderUserCard: (
    card: UserCard,
  ) => Promise<Uint8Array<ArrayBuffer>>;
}

const textResponse = (body: string, status: number, cacheControl: string) =>
  new Response(body, {
    status,
    headers: {
      "content-type": "text/plain; charset=utf-8",
      "cache-control": cacheControl,
    },
  });

const redirect = (location: string, cacheControl: string) =>
  new Response(null, {
    status: 302,
    headers: { location, "cache-control": cacheControl },
  });

const permanentRedirect = (location: string, cacheControl: string) =>
  new Response(null, {
    status: 301,
    headers: { location, "cache-control": cacheControl },
  });

const imageResponse = (
  png: Uint8Array<ArrayBuffer>,
  cacheControl: string,
  method: string,
): Response => {
  const headers = {
    "content-type": "image/png",
    "content-length": String(png.byteLength),
    "cache-control": cacheControl,
  };

  // A HEAD must describe the representation without rendering a body; the
  // image is still rendered so Content-Length is the real one.
  return new Response(method === "HEAD" ? null : png, { status: 200, headers });
};

const methodNotAllowed = () =>
  new Response("Method Not Allowed", {
    status: 405,
    headers: { allow: "GET, HEAD", "cache-control": "no-store" },
  });

/**
 * Builds the route handler. It returns null for every path it does not own, so
 * the middleware can fall through to the page render.
 */
export const createOgRoutes =
  (deps: OgRouteDependencies) =>
  async (request: Request): Promise<Response | null> => {
    const url = new URL(request.url);
    const profile = profileCardPattern.exec(url.pathname);
    const owns =
      url.pathname === siteCardPath ||
      url.pathname === meCardPath ||
      profile !== null;

    if (!owns) return null;

    const method = request.method.toUpperCase();

    if (method !== "GET" && method !== "HEAD") return methodNotAllowed();

    try {
      if (url.pathname === siteCardPath) {
        const versioned = requestedVersion(url) === deps.siteVersion;

        return imageResponse(
          await deps.renderSiteCard(),
          versioned ? siteCardCacheControl : siteCardFallbackCacheControl,
          method,
        );
      }

      if (url.pathname === meCardPath) {
        const outcome = await deps.meCard(request);

        if (outcome._tag === "unauthorized") {
          return textResponse("Unauthorized", 401, privateCardCacheControl);
        }

        // A disabled feature is hidden, not explained (ARCHITECTURE §9): the
        // same 404 a private profile gives, so the route cannot be used to
        // discover that public profiles exist.
        if (!(await deps.publicProfilesEnabled(outcome.targetingKey))) {
          return textResponse("Not Found", 404, missCacheControl);
        }

        return imageResponse(
          await deps.renderUserCard(outcome.card),
          privateCardCacheControl,
          method,
        );
      }

      const rawName = profile?.[1];

      if (rawName === undefined) {
        return textResponse("Not Found", 404, missCacheControl);
      }

      let username: string;

      try {
        username = decodeURIComponent(rawName);
      } catch {
        return textResponse("Not Found", 404, missCacheControl);
      }

      // The app's routing flag controls `/@username` and sharing, so the
      // image disappears with the page. A public request has no account to
      // target, and the reserved `anonymous` key is how Flagship scopes
      // everyone before sign-in.
      if (!(await deps.publicProfilesEnabled("anonymous"))) {
        return textResponse("Not Found", 404, missCacheControl);
      }

      const resolution = await deps.resolvePublic(username);

      if (resolution._tag === "not-found") {
        // The same answer for an unknown and a private profile: the image
        // route must not confirm that a private one exists.
        return textResponse("Not Found", 404, missCacheControl);
      }

      if (resolution._tag === "redirect") {
        return permanentRedirect(
          profileCardPath(resolution.to),
          nameRedirectCacheControl,
        );
      }

      if (requestedVersion(url) !== resolution.view.summaryVersion) {
        return redirect(
          profileCardPath(resolution.view.username, resolution.view.summaryVersion),
          versionRedirectCacheControl,
        );
      }

      return imageResponse(
        await deps.renderUserCard(userCardOf(resolution.view)),
        profileCardCacheControl,
        method,
      );
    } catch (error) {
      console.error("Share card render failed", error);

      return textResponse(
        "The share card could not be rendered.",
        502,
        missCacheControl,
      );
    }
  };

/** The parts of a public view a card shows; hidden sections stay null. */
const userCardOf = (view: {
  readonly displayName: string;
  readonly username: string;
  readonly period: UserCard["period"];
  readonly totals: {
    readonly listens: number;
    readonly listeningMs: number;
    readonly artists: number;
    readonly streak: { readonly current: number };
  } | null;
  readonly topArtists: UserCard["topArtists"];
}): UserCard => ({
  displayName: view.displayName,
  username: view.username,
  period: view.period,
  totals:
    view.totals === null
      ? null
      : {
          listens: view.totals.listens,
          listeningMs: view.totals.listeningMs,
          artists: view.totals.artists,
          streak: view.totals.streak.current,
        },
  topArtists: view.topArtists,
});
