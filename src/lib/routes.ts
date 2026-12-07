/**
 * Every path the app router serves. The router builds its route table from
 * this list, and the SEO helpers read it to tell a real page from a 404, so a
 * new route only has to be added here and given a page.
 *
 * Keep this free of page imports: the server and tests load it directly.
 */
export const appPaths = [
  "/",
  "/story",
  "/favourites/tracks",
  "/favourites/albums",
  "/export",
  "/discover",
  "/account",
  "/privacy",
  "/security",
  "/login",
] as const;

export type AppPath = (typeof appPaths)[number];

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

const appPathSet = new Set<string>(appPaths.map(routeKey));

/** Whether the router has a page for this URL. Anything else renders the 404 page. */
export const isAppPath = (path: string) => appPathSet.has(routeKey(path));
