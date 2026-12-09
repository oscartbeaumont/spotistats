import { For, Show } from "solid-js";

import type { ListeningInsights } from "~/api";

const tones = ["bg-cobalt", "bg-coral", "bg-lilac", "bg-butter", "bg-cobalt"];

/**
 * The ranked artist list with a proportional bar per row. The bar is the
 * artist's share of the leader, not of the whole period, so the first row is
 * always full and the ranking reads at a glance.
 */
export function TopArtistsList(props: {
  insights: ListeningInsights;
  class?: string;
}) {
  const rows = () => props.insights.topArtists.slice(0, 5);
  const most = () => Math.max(1, rows()[0]?.listens ?? 1);

  return (
    <section class={`min-w-0 rounded-tile bg-surface p-pad ${props.class ?? ""}`}>
      <h2 class="text-card-title font-semibold text-ink">Top artists</h2>

      <Show
        when={rows().length > 0}
        fallback={
          <p class="mt-3 text-small text-mute">
            Artists you play most will be ranked here.
          </p>
        }
      >
        <ol class="mt-4 space-y-3.5">
          <For each={rows()}>
            {(artist, index) => (
              <li>
                <div class="flex items-baseline justify-between gap-3">
                  <span class="truncate text-body font-normal text-ink">
                    {artist.name}
                  </span>
                  <span class="font-mono text-[0.6875rem] text-mute">
                    {artist.listens.toLocaleString()}
                  </span>
                </div>
                <div class="mt-1.5 h-1.5 overflow-hidden rounded-pill bg-prev">
                  <div
                    class={`h-full origin-left rounded-pill ${
                      tones[index() % tones.length] ?? "bg-cobalt"
                    }`}
                    style={{ transform: `scaleX(${artist.listens / most()})` }}
                  />
                </div>
              </li>
            )}
          </For>
        </ol>
      </Show>
    </section>
  );
}
