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
