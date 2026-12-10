import { For, Show } from "solid-js";

import type { ListeningInsights } from "~/api";
import { useSession } from "~/client/session";
import { openInTargets } from "~/lib/openIn";

import { ArtistCover } from "./ArtistCover";
import { OpenInMenu } from "./OpenInMenu";

const tones = ["bg-cobalt", "bg-coral", "bg-lilac", "bg-butter", "bg-cobalt"];

/**
 * The ranked artist list with a proportional bar per row. The bar is the
 * artist's share of the leader, not of the whole period, so the first row is
 * always full and the ranking reads at a glance.
 *
 * A row opens the artist in the services this account has connected: the
 * stored result when one exists, a search otherwise.
 */
export function TopArtistsList(props: {
  insights: ListeningInsights;
  class?: string;
}) {
  const session = useSession();

  const rows = () => props.insights.topArtists.slice(0, 5);
  const most = () => Math.max(1, rows()[0]?.listens ?? 1);

  const services = () => {
    const state = session.state();

    if (state.status !== "signed-in") return [];

    return state.data.identities
      .filter((identity) => identity.status !== "revoked")
      .map((identity) => identity.service);
  };

  return (
    <section class={`min-w-0 rounded-tile bg-surface p-pad ${props.class ?? ""}`}>
      <h2 class="text-card-title font-semibold text-ink">Top artists</h2>

      <Show
        when={rows().length > 0}
        fallback={
          <p class="mt-3 text-small text-mute">
            No artists to rank yet.
          </p>
        }
      >
        <ol class="mt-3 space-y-0.5">
          <For each={rows()}>
            {(artist, index) => (
              <li>
                <OpenInMenu
                  targets={openInTargets(
                    {
                      kind: "artist",
                      name: artist.name,
                      links: artist.links,
                    },
                    services(),
                  )}
                  label={`Open ${artist.name}`}
                  class="-mx-1.5 flex min-w-0 items-center gap-2.5 rounded-control px-1.5 py-1.5 transition-colors duration-[var(--dur-hover)] hover:bg-prev/50"
                >
                  <ArtistCover src={artist.imageUrl} name={artist.name} />
                  <div class="min-w-0 flex-1">
                    <div class="flex items-baseline justify-between gap-3">
                      <span class="truncate text-body font-normal text-ink">
                        {artist.name}
                      </span>
                      <span class="shrink-0 font-mono text-[0.6875rem] text-mute">
                        {artist.listens.toLocaleString()} plays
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
                  </div>
                </OpenInMenu>
              </li>
            )}
          </For>
        </ol>
      </Show>
    </section>
  );
}
