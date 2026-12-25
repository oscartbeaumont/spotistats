import { appPaths } from "./routes";

/**
 * Names nobody may claim, whatever their account (ARCHITECTURE §11).
 *
 * Two kinds live here. The explicit words are routes, system names, staff and
 * impersonation terms, and the service brands a profile must not pretend to
 * be. The rest are read from `appPaths`, so a route that grows a new first
 * segment cannot leave its name free for a user to take: `/@story` and
 * `/story` must never mean different things.
 *
 * Lowercase and alphabetical, and the tests keep it that way.
 */
const blockedNames = [
  "about",
  "abuse",
  "account",
  "admin",
  "administrator",
  "albums",
  "api",
  "app",
  "apple",
  "applemusic",
  "billing",
  "blog",
  "deezer",
  "discover",
  "docs",
  "email",
  "everyplay",
  "export",
  "favourites",
  "google",
  "help",
  "helpdesk",
  "lastfm",
  "library",
  "login",
  "logout",
  "mail",
  "me",
  "mod",
  "moderator",
  "null",
  "official",
  "oscar",
  "oscartbeaumont",
  "payments",
  "postmaster",
  "privacy",
  "register",
  "root",
  "security",
  "settings",
  "signin",
  "signup",
  "soundcloud",
  "spotify",
  "spotistats",
  "staff",
  "status",
  "story",
  "support",
  "system",
  "team",
  "terms",
  "tidal",
  "top",
  "tracks",
  "transfer",
  "u",
  "undefined",
  "user",
  "users",
  "verified",
  "webmaster",
  "www",
  "you",
  "youtube",
  "youtubemusic",
] as const;

/** The first segment of every route the app serves; "/" has none. */
const routeSegments = appPaths.flatMap((path) =>
  path.split("/").filter((segment) => segment.length > 0),
);

/**
 * Every reserved name, deduplicated and sorted. `isReservedUsername` reads the
 * set built from it, so a name added above is blocked without a second edit.
 */
export const reservedUsernames: readonly string[] = [
  ...new Set<string>([...blockedNames, ...routeSegments]),
].sort();

const reserved = new Set(reservedUsernames);

/** Whether `name` is reserved. Callers validate and lowercase it first. */
export const isReservedUsername = (name: string): boolean => reserved.has(name);
