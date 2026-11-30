import { coverFallback, coverPlaceholder } from "~/lib/images";

/**
 * An album, playlist, track or profile cover.
 *
 * Spotify serves artwork from a CDN whose URLs expire, and an `<img>` has no
 * fallback of its own: a cover whose URL starts failing stays a broken image.
 * This swaps it for the placeholder instead.
 */
export function CoverImage(props: {
  src: string | null | undefined;
  alt: string;
  class?: string;
}) {
  return (
    <img
      src={props.src ?? coverPlaceholder}
      alt={props.alt}
      class={props.class}
      onError={(event) => {
        const next = coverFallback(event.currentTarget.src);
        if (next !== null) event.currentTarget.src = next;
      }}
    />
  );
}
