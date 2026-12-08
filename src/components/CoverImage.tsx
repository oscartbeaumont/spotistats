import { coverFallback, coverPlaceholder } from "~/lib/images";

/**
 * An album, playlist, track or profile cover.
 *
 * Spotify serves artwork from a CDN whose URLs expire, and an `<img>` has no
 * fallback of its own: a cover whose URL starts failing stays a broken image.
 * This swaps it for the placeholder instead.
 *
 * Off-screen art is lazy and decoded off the main thread, so a long ranked
 * list does not compete with the page's largest content. The one cover above
 * the fold on a page passes `priority`, which makes it eager and tells the
 * browser it is the candidate to fetch first.
 */
export function CoverImage(props: {
  src: string | null | undefined;
  alt: string;
  class?: string;
  priority?: boolean;
  width?: number;
  height?: number;
}) {
  return (
    <img
      src={props.src ?? coverPlaceholder}
      alt={props.alt}
      class={props.class}
      width={props.width}
      height={props.height}
      loading={props.priority ? "eager" : "lazy"}
      fetchpriority={props.priority ? "high" : undefined}
      decoding={props.priority ? undefined : "async"}
      onError={(event) => {
        const next = coverFallback(event.currentTarget.src);
        if (next !== null) event.currentTarget.src = next;
      }}
    />
  );
}
