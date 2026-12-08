/**
 * Track-name normalisation shared by the UserStore and (from T19) the matching
 * engine.
 *
 * The UserStore uses it to build `tracks.norm_key`: two services that have no
 * shared id or ISRC still resolve to one row when they name the same song the
 * same way. Matching will read version information separately, so this strips
 * it rather than letting "(Live)" become part of the key.
 */

/** Parenthesised featuring credits, e.g. `(feat. Someone)` or `[with X]`. */
const featuredCredit = /[([{]\s*(?:feat\.?|ft\.?|featuring|with)\b[^)\]}]*[)\]}]/gi;

/** Trailing featuring credits, e.g. `Song - feat. Someone`. */
const trailingFeatured = /\s+[-–—]\s+(?:feat\.?|ft\.?|featuring|with)\b.*$/i;

/**
 * Bare trailing credits, e.g. an artist string of `M83 feat. Someone`.
 * "with" is left alone here because it is often part of the title itself.
 */
const trailingCredit = /\s+(?:feat\.?|ft\.?|featuring)\b.*$/i;

/** Parenthesised version labels, e.g. `(Remastered)` or `(Radio Edit)`. */
const versionParenthetical =
  /[([{][^)\]}]*(?:remaster(?:ed)?|radio edit|edit|live|remix|acoustic|instrumental|karaoke|cover|sped up|slowed|demo|version)\b[^)\]}]*[)\]}]/gi;

/** Trailing version labels, e.g. `Song - 2011 Remaster`. */
const versionSuffix =
  /\s+[-–—]\s+(?:\d{4}\s+)?(?:remaster(?:ed)?|radio edit|edit|live|remix|acoustic|instrumental|karaoke|cover|sped up|slowed|demo)\b.*$/i;

const punctuation = /[^\p{L}\p{N}]+/gu;

/**
 * Reduces a title or artist to a comparison key.
 *
 * NFKD plus the combining-mark strip keeps non-Latin scripts intact while
 * folding accents; everything else removes the noise that varies between
 * services (featuring credits, remaster labels, punctuation, case).
 */
export const normalise = (value: string): string =>
  value
    .normalize("NFKD")
    .replaceAll(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replaceAll("&", " and ")
    .replaceAll(featuredCredit, " ")
    .replace(trailingFeatured, "")
    .replace(trailingCredit, " ")
    .replaceAll(versionParenthetical, " ")
    .replace(versionSuffix, "")
    .replaceAll(punctuation, " ")
    .trim()
    .replaceAll(/\s+/g, " ");
