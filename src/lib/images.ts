/** A Spotify image, of which clients only ever display the first. */
interface SpotifyImage {
  readonly url: string;
}

/**
 * The first image URL in a Spotify image list, or `undefined` when the list is
 * missing or empty.
 *
 * Every surface that shows a cover reads the same nested field, so it lives
 * here instead of each one walking `images[0].url` itself.
 */
export function firstImageUrl(
  images: readonly SpotifyImage[] | null | undefined,
): string | undefined {
  return images?.[0]?.url;
}

/** The cover shown when Spotify has no image, or its image URL fails. */
export const coverPlaceholder = "/assets/placeholder.svg";

/**
 * The source a cover should switch to after its own URL failed to load, or
 * `null` when it already shows the placeholder.
 *
 * Spotify's image URLs expire, so a saved cover can start returning an error.
 * The browser leaves that `<img>` broken unless the error swaps the source.
 */
export function coverFallback(currentSource: string): string | null {
  return currentSource.endsWith(coverPlaceholder) ? null : coverPlaceholder;
}
