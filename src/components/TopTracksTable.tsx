import { For, Show } from "solid-js";

import type { ListeningInsights } from "~/api";

import { CoverImage } from "./CoverImage";

/**
 * The ranked track table (DESIGN.md → Overview). Rankings are the store's, so
 * this only draws them: an empty period says so instead of showing a blank
 * card, and the action leads to the full list on Top music.
 */
export function TopTracksTable(props: {
  insights: ListeningInsights;
  class?: string;
}) {
  const rows = () => props.insights.topTracks.slice(0, 5);
  const total = () => props.insights.totals.tracks;

  return (
    <section class={`min-w-0 rounded-tile bg-surface ${props.class ?? ""}`}>
      <header class="flex items-center justify-between gap-4 border-b border-line p-pad pb-3">
        <h2 class="text-card-title font-semibold text-ink">Top tracks</h2>
        <a
          href="/top/tracks"
          class="no-underline text-small text-mute transition-colors duration-[var(--dur-hover)] hover:text-ink"
        >
          {total() > 0 ? `All ${total().toLocaleString()} tracks →` : "Top music →"}
        </a>
      </header>

      <Show
        when={rows().length > 0}
        fallback={
          <p class="px-pad py-8 text-small text-mute">
            Tracks you play most will be ranked here.
          </p>
        }
      >
        <ol class="mt-3 pb-1">
          <For each={rows()}>
            {(track, index) => (
              <li class="flex items-center gap-3 border-t border-line px-pad py-2.5 transition-colors duration-[var(--dur-hover)] first:border-t-0 hover:bg-prev/50">
                <span class="w-5 shrink-0 font-mono text-[0.6875rem] text-mute">
                  {String(index() + 1).padStart(2, "0")}
                </span>
                <CoverImage
                  src={track.imageUrl}
                  alt=""
                  class="size-9 shrink-0 rounded-control object-cover"
                />
                <div class="min-w-0 flex-1">
                  <p class="truncate text-body font-normal leading-tight text-ink">
                    {track.name}
                  </p>
                  <p class="truncate text-small text-mute">
                    {track.artistNames ?? "Unknown artist"}
                  </p>
                </div>
                <span class="shrink-0 font-mono text-[0.6875rem] text-mute">
                  {track.listens.toLocaleString()} plays
                </span>
              </li>
            )}
          </For>
        </ol>
      </Show>
    </section>
  );
}
