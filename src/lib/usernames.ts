import {
  RegExpMatcher,
  englishDataset,
  englishRecommendedTransformers,
  skipNonAlphabeticTransformer,
} from "obscenity";

import { isReservedUsername } from "./reservedUsernames";

/**
 * Username rules (ARCHITECTURE §11): 3 to 20 characters of `a-z 0-9 _ .`,
 * no separator runs, and nothing that impersonates the app, its staff or a
 * music service. The name is stored lowercase, so `Oscar` and `oscar` are the
 * same claim.
 */

export const usernameMinLength = 3;
export const usernameMaxLength = 20;

/** A rename is allowed once a week; the old name then redirects for 30 days. */
export const renameCooldownMs = 7 * 24 * 60 * 60 * 1000;
export const redirectHoldMs = 30 * 24 * 60 * 60 * 1000;

export type UsernameReason =
  | "length"
  | "characters"
  | "reserved"
  | "impersonation"
  | "profanity"
  | "pattern";

/**
 * `"ok"` or the one reason the name cannot be used.
 *
 * A single reason rather than a list: the form shows one line of help, and the
 * first failing rule is the one worth explaining.
 */
export type UsernameValidation = "ok" | { readonly reason: UsernameReason };

/**
 * The form a name is stored and compared in. Trimming first keeps a pasted
 * name from failing on whitespace the user cannot see.
 */
export const normalizeUsername = (name: string): string =>
  name.trim().toLowerCase();

/**
 * Words a profile may not merely *contain*. The exact same words are reserved
 * above; this list catches "`spotifyfan`" and "`admin_oscar`", which would
 * otherwise read as official to anyone glancing at the URL.
 */
const impersonationWords = [
  "admin",
  "support",
  "official",
  "staff",
  "moderator",
  "everyplay",
  "spotistats",
  "security",
  "verify",
  "billing",
  "help",
] as const;

/** Service brands, so no profile can pass itself off as a streaming service. */
const serviceBrands = [
  "spotify",
  "apple",
  "applemusic",
  "youtube",
  "youtubemusic",
  "google",
  "lastfm",
  "soundcloud",
  "tidal",
  "deezer",
] as const;

const impersonationPatterns = [...impersonationWords, ...serviceBrands];

/**
 * The profanity matcher.
 *
 * `skipNonAlphabetic` is added to the recommended transformers so a name
 * cannot dodge the filter with the characters usernames actually allow:
 * `f.u.c.k` and `s_h_i_t` collapse to the same word as `fuck` and `shit`.
 * The matcher is built once per isolate rather than per validation.
 */
const profanity = new RegExpMatcher({
  ...englishDataset.build(),
  blacklistMatcherTransformers: [
    ...(englishRecommendedTransformers.blacklistMatcherTransformers ?? []),
    skipNonAlphabeticTransformer(),
  ],
  whitelistMatcherTransformers:
    englishRecommendedTransformers.whitelistMatcherTransformers,
});

/** The grammar from ARCHITECTURE §11: alphanumeric at both ends. */
const shape = /^[a-z0-9](?:[a-z0-9._]*[a-z0-9])$/;

/** Two separators in a row, in any combination, are a typo trap and a spoof. */
const separatorRun = /[._]{2}/;

/**
 * Validates a name in the form users type it.
 *
 * Checks run cheapest and most specific first. Length, then the alphabet, so
 * "hello world" is a characters problem rather than a length one; the
 * placement rules next; then the three reputation rules, where an exact
 * reserved word beats a mere impersonation substring.
 */
export const validateUsername = (raw: string): UsernameValidation => {
  const name = normalizeUsername(raw);

  if (name.length < usernameMinLength || name.length > usernameMaxLength) {
    return { reason: "length" };
  }

  if (!/^[a-z0-9._]+$/.test(name)) return { reason: "characters" };

  if (!shape.test(name) || separatorRun.test(name)) return { reason: "pattern" };

  // Separators are legal inside a name, so `adm.in` reads as "admin" and
  // `spot.ify` as the service. Check the compact form as well, or the filter
  // is a spelling exercise.
  const compact = name.replaceAll(/[._]/g, "");

  if (isReservedUsername(name) || isReservedUsername(compact)) {
    return { reason: "reserved" };
  }

  if (
    impersonationPatterns.some(
      (word) => name.includes(word) || compact.includes(word),
    )
  ) {
    return { reason: "impersonation" };
  }

  if (profanity.hasMatch(name)) return { reason: "profanity" };

  return "ok";
};
