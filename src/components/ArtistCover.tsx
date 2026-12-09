import { Show } from "solid-js";

import { externalHref } from "~/lib/url";
import { initialsFor } from "~/ui/initials";

import { CoverImage } from "./CoverImage";

/**
 * The artist's best cover, or a tinted initial when no track image exists.
 * Artists have no artwork of their own in the store, so the image comes from
 * the track it was played on; the fallback keeps the row's rhythm when there
 * is none.
 *
 * Shared by the signed-in overview and a public profile, so an artist reads
 * the same wherever their ranking appears.
 */
export function ArtistCover(props: { src?: string | null; name: string }) {
  const src = () => externalHref(props.src);
  const initial = () => initialsFor(props.name).slice(0, 1);

  return (
    <Show
      when={src()}
      fallback={
        <span
          aria-hidden="true"
          class="grid size-8 shrink-0 place-items-center rounded-pill bg-gradient-to-br from-cobalt to-lilac text-[0.6875rem] font-semibold text-white"
        >
          {initial() || "♪"}
        </span>
      }
    >
      {(url) => (
        <CoverImage
          src={url()}
          alt=""
          class="size-8 shrink-0 rounded-pill bg-prev object-cover"
        />
      )}
    </Show>
  );
}
