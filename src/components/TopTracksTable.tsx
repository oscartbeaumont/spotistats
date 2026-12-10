import { For, Show } from "solid-js";

import type { ListeningInsights } from "~/api";
import { useSession } from "~/client/session";
import { openInTargets } from "~/lib/openIn";

import { CoverImage } from "./CoverImage";
import { OpenInMenu } from "./OpenInMenu";

/**
 * The ranked track table (DESIGN.md → Overview). Rankings are the store's, so
 * this only draws them: an empty period says so instead of showing a blank
 * card, and the action leads to the full list on Top music.
 *
 * A row opens the track in the services this account has connected: the stored
 * result when it belongs to that provider, a search otherwise.
 */
export function TopTracksTable(props: {
  insights: ListeningInsights;
  class?: string;
}) {
  const session = useSession();

  const rows = () => props.insights.topTracks.slice(0, 5);
  const total = () => props.insights.totals.tracks;

  const services = () => {
    const state = session.state();

    if (state.status !== "signed-in") return [];

    return state.data.identities
      .filter((identity) => identity.status !== "revoked")
      .map((identity) => identity.service);
  };

  const targets = (
    track: ListeningInsights["topTracks"][number],
  ) =>
    openInTargets(
      {
        kind: "track",
        name: track.name,
        artistNames: track.artistNames,
        service: track.service ?? null,
        externalUrl: track.externalUrl,
        // Stored pages for other providers beat a title search for them.
        links: track.links ?? null,
      },
      services(),
    );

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
            No tracks to rank yet.
          </p>
        }
      >
        <ol class="mt-3 pb-1">
          <For each={rows()}>
            {(track, index) => (
              <li class="border-t border-line first:border-t-0">
                <OpenInMenu
                  targets={targets(track)}
                  label={`Open ${track.name}${
                    track.artistNames === null || track.artistNames === undefined
                      ? ""
                      : ` by ${track.artistNames}`
                  }`}
                  class="flex items-center gap-3 px-pad py-2.5 transition-colors duration-[var(--dur-hover)] hover:bg-prev/50"
                >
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
                  <span class="min-w-0 text-right font-mono text-[0.6875rem] text-mute">
                    {track.listens.toLocaleString()} plays
                  </span>
                </OpenInMenu>
              </li>
            )}
          </For>
        </ol>
      </Show>
    </section>
  );
}
