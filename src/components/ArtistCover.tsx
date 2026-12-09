import { Show } from "solid-js";

import { externalHref } from "~/lib/url";
import { initialsFor } from "~/ui/initials";

import { CoverImage } from "./CoverImage";

const coverSizes = {
  sm: "size-8",
  md: "size-10",
} as const;

/**
 * The artist's best cover, or a tinted initial when no image exists.
 *
 * Artists have no artwork of their own in the store, so the image is a stored
 * artist portrait when one was resolved, and otherwise the artwork of a track
 * they were played on. The fallback keeps the row's rhythm when there is
 * neither.
 *
 * Shared by the signed-in overview, the top lists and a public profile, so an
 * artist reads the same wherever their ranking appears.
 */
export function ArtistCover(props: {
  src?: string | null;
  name: string;
  size?: keyof typeof coverSizes;
}) {
  const src = () => externalHref(props.src);
  const initial = () => initialsFor(props.name).slice(0, 1);
  const size = () => coverSizes[props.size ?? "sm"];

  return (
    <Show
      when={src()}
      fallback={
        <span
          aria-hidden="true"
          class={`grid ${size()} shrink-0 place-items-center rounded-pill bg-gradient-to-br from-cobalt to-lilac text-[0.6875rem] font-semibold text-white`}
        >
          {initial() || "♪"}
        </span>
      }
    >
      {(url) => (
        <CoverImage
          src={url()}
          alt=""
          class={`${size()} shrink-0 rounded-pill bg-prev object-cover`}
        />
      )}
    </Show>
  );
}
