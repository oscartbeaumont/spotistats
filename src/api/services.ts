import { Schema } from "effect";

/**
 * The music services a Spotistats account can connect (ARCHITECTURE §6).
 *
 * It lives in its own module because both the HTTP contract and the shared
 * service model name it, and the import contract needs the same list: keeping
 * the definition here lets those modules agree without importing each other in
 * a cycle.
 */
export const ServiceId = Schema.Literals([
  "spotify",
  "apple-music",
  "youtube-music",
  "lastfm",
  "soundcloud",
]);

export type ServiceId = typeof ServiceId.Type;
