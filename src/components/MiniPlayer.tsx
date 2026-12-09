import { Show } from "solid-js";

import { nowPlaying, nowPlayingVisible } from "~/client/nowPlaying";
import { serviceLabel } from "~/ui/services";

/**
 * The mini now-playing strip above the phone's tab bar. It sits on ink so it
 * reads as the live part of the page, and the equaliser is the one moving
 * thing (paused for reduced motion by the stylesheet).
 *
 * It renders nothing while the Overview's full card is on screen: the same
 * track twice at once would only hide the card's progress. The observer lives
 * on the card; this component only reads its answer.
 */
export function MiniPlayer() {
  return (
    <Show when={nowPlayingVisible() ? null : nowPlaying()}>
      {(info) => (
        <a
          href="/overview"
          data-mini-player
          class="no-underline mx-2 mb-2 flex items-center gap-3 rounded-tile bg-ink px-3 py-2.5 text-white shadow-[0_10px_24px_rgb(18_18_18_/_0.22)]"
          aria-label={`Now playing: ${info().title} by ${info().artists.join(", ")} on ${serviceLabel(info().service)}`}
        >
          <Show
            when={info().imageUrl}
            fallback={
              <span class="size-10 shrink-0 rounded-control bg-white/15" aria-hidden="true" />
            }
          >
            {(src) => (
              <img
                src={src()}
                alt=""
                width="40"
                height="40"
                class="size-10 shrink-0 rounded-control object-cover"
              />
            )}
          </Show>
          <span class="min-w-0 flex-1">
            <span class="block truncate text-small font-semibold">{info().title}</span>
            <span class="block truncate text-[0.6875rem] text-white/70">
              {info().artists.join(", ")}
            </span>
          </span>
          {/* The card's own three-bar equaliser, so the two surfaces read as
              one player. */}
          <span class="flex h-5 w-5 shrink-0 items-end justify-between gap-[2px] text-butter" aria-hidden="true">
            <span class="equaliser-bar h-full w-[3px] rounded-pill bg-current" />
            <span class="equaliser-bar h-full w-[3px] rounded-pill bg-current" />
            <span class="equaliser-bar h-full w-[3px] rounded-pill bg-current" />
          </span>
        </a>
      )}
    </Show>
  );
}
