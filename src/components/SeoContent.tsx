import { For } from "solid-js";

import { siteFaq } from "~/lib/seo";
import { Button } from "~/ui/Button";

const features = [
  {
    title: "Listening history that lasts",
    detail:
      "Spotify only shows a short recent window. Spotistats keeps a running history so your stats build over time.",
  },
  {
    title: "Top artists & tracks",
    detail:
      "All-time favourites, monthly obsessions, and the tracks you keep coming back to.",
  },
  {
    title: "Streaks & listening habits",
    detail:
      "Listening streaks, hourly patterns, weekdays, and the shape of your year.",
  },
  {
    title: "Backup & export",
    detail:
      "Download your playlists as CSV, or export every listen Spotistats stores as JSON or CSV.",
  },
  {
    title: "Opt-in and private",
    detail:
      "Stats sync is your choice. Your listening history stays yours, and you can delete it at any time.",
  },
  {
    title: "Free, with no ads",
    detail: "A focused dashboard for your music, not another feed.",
  },
];

/** Public, indexable product copy shown below the sign-in screen. */
export function SeoContent(props: {
  onConnect: () => void;
  signingIn: boolean;
}) {
  return (
    <section
      aria-labelledby="about-spotistats"
      class="border-t-4 border-[var(--ink)] px-5 py-14 md:px-10 lg:px-12"
    >
      <div class="mx-auto grid w-full max-w-[1440px] gap-12 xl:grid-cols-[minmax(0,1.1fr)_minmax(22rem,0.9fr)]">
        <div>
          <div class="eyebrow">About Spotistats</div>
          <h2
            id="about-spotistats"
            class="mt-3 max-w-4xl text-display font-black uppercase leading-none tracking-tighter"
          >
            Spotify listening stats that last longer than Wrapped.
          </h2>
          <p class="prose mt-5 max-w-3xl">
            Spotistats is a free Spotify stats app and listening-history
            tracker. Spotify shows a short recently-played list and a yearly
            Wrapped recap; Spotistats keeps the long view: your top artists and
            tracks over time, listening streaks, hourly habits, and the shape of
            your year. Back up your playlists and export the listening data it
            stores whenever you want.
          </p>

          <div class="mt-8 grid gap-3 sm:grid-cols-2">
            <For each={features}>
              {(feature) => (
                <div class="card-sm">
                  <h3 class="text-xs font-black uppercase tracking-widest">
                    {feature.title}
                  </h3>
                  <p class="prose mt-2 text-xs">{feature.detail}</p>
                </div>
              )}
            </For>
          </div>
        </div>

        <div>
          <div class="eyebrow">Frequently asked questions</div>
          <h2 class="mt-3 text-2xl font-black uppercase leading-none tracking-tighter md:text-3xl">
            Spotify stats, answered.
          </h2>
          <div class="mt-6 space-y-3">
            <For each={siteFaq}>
              {(item) => (
                <div class="card-sm">
                  <h3 class="text-xs font-black uppercase tracking-wide">
                    {item.question}
                  </h3>
                  <p class="prose mt-2 text-xs">{item.answer}</p>
                </div>
              )}
            </For>
          </div>
        </div>
      </div>

      <div class="card card-accent mx-auto mt-12 flex w-full max-w-[1440px] flex-col gap-5 md:flex-row md:items-center md:justify-between md:p-8">
        <div>
          <div class="eyebrow text-[var(--ink)]">Your music, with receipts</div>
          <p class="mt-2 max-w-2xl text-lg font-black uppercase leading-tight tracking-tight md:text-2xl">
            Connect Spotify and see your listening history take shape.
          </p>
        </div>
        <Button
          variant="solid"
          class="shrink-0 py-3"
          disabled={props.signingIn}
          onClick={props.onConnect}
        >
          {props.signingIn ? "Connecting_" : "Connect Spotify →"}
        </Button>
      </div>
    </section>
  );
}
