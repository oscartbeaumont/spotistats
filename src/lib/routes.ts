/**
 * Every path the app router serves. The router builds its route table from
 * this list, and the server middleware reads it for redirects and for telling
 * a real page from a 404, so a new route only has to be added here and given a
 * page.
 *
 * Keep this free of page imports: the server and tests load it directly.
 */

/** Pages whose address has no parameters. */
export const appPaths = [
  "/",
  "/overview",
  "/signin",
  "/top/tracks",
  "/top/artists",
  "/top/albums",
  "/library",
  "/library/transfer",
  "/settings",
  "/settings/profile",
  "/settings/connections",
  "/settings/connections/merge",
  "/settings/data",
  "/rewind",
  "/terms",
  "/privacy",
  "/security",
] as const;

/**
 * Pages whose address carries a value. `:param` matches one path segment, and
 * the router compares the whole path in `routeKey` form (case and a single
 * trailing slash do not matter), so the two lists stay in step.
 */
export const appPatterns = ["/library/jobs/:id", "/@:username"] as const;

export type AppPath = (typeof appPaths)[number];

/**
 * Paths that exist only in development, like the design system gallery.
 *
 * They are kept out of `appPaths` so the production router has no such route
 * and the server answers 404, while the development build can still serve them
 * without a session.
 */
export const devPaths: readonly string[] = import.meta.env.DEV
  ? ["/__ui"]
  : [];

/**
 * The old addresses, and where each one now lives (ARCHITECTURE §13).
 *
 * These are real 301s from the server rather than client redirects: the point
 * is that a search result or a bookmark lands on the new page without losing
 * its ranking, which a client-side `navigate()` cannot do.
 */
export const legacyRedirects = [
  ["/favourites/tracks", "/top/tracks"],
  ["/favourites/albums", "/top/albums"],
  ["/export", "/library"],
  ["/account", "/settings"],
  ["/discover", "/"],
  ["/login", "/signin"],
  ["/story", "/rewind"],
] as const satisfies ReadonlyArray<readonly [string, string]>;

const legacyRedirectMap = new Map<string, string>(legacyRedirects);

/**
 * The form the router compares paths in.
 *
 * `@solidjs/router` ignores case and tolerates a single trailing slash, so
 * `/Account/` and `/account` name the same page, while `/account//` names
 * none. Everything that decides whether a URL is a real page compares paths in
 * this form, so the server and the client reach the same answer.
 */
export function routeKey(path: string) {
  const singleTrailingSlash =
    path.length > 1 && path.endsWith("/") && !path.endsWith("//");

  return (singleTrailingSlash ? path.slice(0, -1) : path).toLowerCase();
}

const escapeRegExp = (value: string) =>
  value.replaceAll(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);

const parameter = /:[A-Za-z0-9_]+/g;

/** One `/a/:b` pattern as the regular expression the router's match implies. */
const patternRegExp = (pattern: string) =>
  new RegExp(
    "^" +
      pattern
        .split("/")
        .map((segment) => escapeRegExp(segment).replaceAll(parameter, "[^/]+"))
        .join("/") +
      "$",
  );

const appPathSet = new Set<string>(appPaths.map(routeKey));
const appPatternsResolved = appPatterns.map((pattern) => ({
  pattern,
  regexp: patternRegExp(pattern),
}));
const devPathSet = new Set<string>(devPaths.map(routeKey));

/**
 * The page a URL names: its literal path for a static page, its pattern for a
 * dynamic one, and `null` for anything the router does not serve.
 */
export function matchedRoute(path: string): string | null {
  const key = routeKey(path);

  if (appPathSet.has(key)) return key;

  for (const candidate of appPatternsResolved) {
    if (candidate.regexp.test(key)) return candidate.pattern;
  }

  return null;
}

/** Whether the router has a page for this URL. Anything else renders the 404 page. */
export const isAppPath = (path: string) => matchedRoute(path) !== null;

/** Whether this is a development-only page, like `/__ui`. */
export const isDevPath = (path: string) => devPathSet.has(routeKey(path));

/** The new address for an old one, or `null` when the path is not legacy. */
export function redirectFor(path: string): string | null {
  return legacyRedirectMap.get(routeKey(path)) ?? null;
}

/**
 * Pages a signed-out visitor may open: the landing page, the read-only sample
 * overview at `/overview`, sign-in, the policies and a public profile.
 * Everything else needs a session.
 *
 * `/overview` is public so its sample can be opened without an account, but
 * it is still the signed-in dashboard: the layout renders the app shell for it
 * whenever there is a session.
 */
const publicPathSet = new Set(
  ["/", "/overview", "/signin", "/terms", "/privacy", "/security"].map(routeKey),
);

export function isPublicPath(path: string): boolean {
  const route = matchedRoute(path);

  if (route === null) return false;
  if (route === "/@:username") return true;

  return publicPathSet.has(routeKey(route));
}

/** Pages that need a session; the middleware redirects a signed-out visitor. */
export function requiresSession(path: string): boolean {
  return isAppPath(path) && !isPublicPath(path);
}

/** The sign-in screen, which a signed-in visitor is sent home from. */
export const isSignInPath = (path: string) => routeKey(path) === "/signin";

/**
 * Pages that render without either shell: the Rewind viewer owns the whole
 * viewport and draws its own chrome (T35).
 */
export const isBarePath = (path: string) => routeKey(path) === "/rewind";

/** The query value the sign-in screen returns to, kept relative on purpose. */
export function signInPath(returnTo?: string): string {
  if (returnTo === undefined) return "/signin";

  const safe = returnTo.startsWith("/") && !returnTo.startsWith("//");

  return safe ? `/signin?return=${encodeURIComponent(returnTo)}` : "/signin";
}

/** The screen a URL shows, for analytics page views and breadcrumbs. */
export type RoutePage =
  | "landing"
  | "signin"
  | "overview"
  | "top"
  | "library"
  | "transfer"
  | "job"
  | "settings"
  | "profile"
  | "rewind"
  | "legal"
  | "not-found";

export function pageNameFor(path: string): RoutePage {
  const route = matchedRoute(path);

  switch (route) {
    case "/":
      return "landing";
    case "/overview":
      return "overview";
    case "/signin":
      return "signin";
    case "/top/tracks":
    case "/top/artists":
    case "/top/albums":
      return "top";
    case "/library":
      return "library";
    case "/library/transfer":
      return "transfer";
    case "/library/jobs/:id":
      return "job";
    case "/settings":
    case "/settings/profile":
    case "/settings/connections":
    case "/settings/connections/merge":
    case "/settings/data":
      return "settings";
    case "/@:username":
      return "profile";
    case "/rewind":
      return "rewind";
    case "/terms":
    case "/privacy":
    case "/security":
      return "legal";
    default:
      return "not-found";
  }
}
