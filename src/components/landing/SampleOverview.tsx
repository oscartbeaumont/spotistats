import { For, Show } from "solid-js";

import type { ServiceId } from "~/api";
import { AnimatedNumber } from "~/components/AnimatedNumber";
import { CoverImage } from "~/components/CoverImage";
import { createPreviewInsights } from "~/lib/previewInsights";
import {
  formatCount,
  formatHours,
  percentChange,
  sampleHeadline,
} from "~/lib/landing";
import { Bars } from "~/ui/Bars";
import { buttonStyles } from "~/ui/Button";
import { Tile } from "~/ui/Tile";

import { StartActions } from "./StartActions";
import { ArrowRightIcon } from "./Icons";

/**
 * The read-only overview behind "Try without an account" (`/overview?sample=1`).
 *
 * It renders the fixture in `src/lib/previewInsights.ts` on the server and the
 * client, never calls the API, and offers no control that could change
 * anything: the only ways out are sign-in and back to the landing page.
 */
export function SampleOverview(props: { enabled: readonly ServiceId[] }) {
  const insights = createPreviewInsights();
  const last = () => insights.trend.at(-1);
  const previous = () => insights.trend.at(-2);
  const listensChange = () =>
    percentChange(last()?.listens ?? 0, previous()?.listens ?? 0);
  const timeChange = () =>
    percentChange(last()?.listeningMs ?? 0, previous()?.listeningMs ?? 0);
  const peakHour = () => {
    let best = 0;

    insights.hours.forEach((value, index) => {
      if (value > (insights.hours[best] ?? 0)) best = index;
    });

    return best;
  };

  return (
    <main class="mx-auto w-full max-w-[1440px] flex-1 px-page py-8 md:py-10">
      <div
        role="status"
        class="flex flex-wrap items-center justify-between gap-3 rounded-tile bg-butter p-4 text-ink"
      >
        <p class="text-body font-semibold">
          Sample data. Sign in to see yours.
        </p>
        <a href="/signin" class={`${buttonStyles("primary", "sm")} self-start sm:self-auto`}>
          Sign in
          <ArrowRightIcon class="size-4" />
        </a>
      </div>

      <p class="mt-10 font-mono text-small text-cobalt">Sample account</p>
      <h1 class="mt-3 max-w-[20ch] hyphens-auto text-display text-ink">
        {sampleHeadline(insights)}
      </h1>
      <p class="mt-4 max-w-[58ch] text-body text-mute">
        These are made-up plays showing what your overview looks like once you
        sign in and turn on history. Nothing here is saved, and nothing can be
        changed.
      </p>

      {/* The same grid as the real overview: two columns on a phone, four
          on a wide screen, and one when enlarged text no longer fits two. */}
      <div class="tile-grid mt-8">
        <Tile
          tone="cobalt"
          label="Listens"
          value={<AnimatedNumber value={insights.totals.listens} format={formatCount} />}
          valueTarget={formatCount(insights.totals.listens)}
          sub="this year"
          delta={{
            value: listensChange().value,
            direction: listensChange().direction,
            label: `${listensChange().value} against last month`,
          }}
          bars={insights.trend.map((point) => point.listens)}
          compact
        />
        <Tile
          tone="butter"
          label="Streak"
          value={
            <AnimatedNumber
              value={insights.streak.current}
              format={(value) => `${Math.round(value)} days`}
            />
          }
          valueTarget={`${insights.streak.current} days`}
          sub="current run"
          delta={{ value: `best ${insights.streak.longest}`, direction: "flat" }}
          bars={insights.weekdays}
          compact
        />
        <Tile
          tone="coral"
          label="Listening time"
          value={
            <AnimatedNumber
              value={insights.totals.listeningMs}
              format={formatHours}
            />
          }
          valueTarget={formatHours(insights.totals.listeningMs)}
          sub="this year"
          delta={{
            value: timeChange().value,
            direction: timeChange().direction,
          }}
          bars={insights.trend.map((point) => point.listeningMs)}
          compact
        />
        <Tile
          tone="lilac"
          label="Artists"
          value={<AnimatedNumber value={insights.totals.artists} format={formatCount} />}
          valueTarget={formatCount(insights.totals.artists)}
          sub={`${formatCount(insights.totals.tracks)} tracks`}
          bars={insights.topArtists.map((artist) => artist.listens)}
          compact
        />
      </div>

      <div class="mt-4 grid gap-gap lg:grid-cols-3">
        <section class="rounded-tile bg-surface p-pad lg:col-span-2">
          <h2 class="text-card-title font-semibold text-ink">Listens by month</h2>
          <Bars
            values={insights.trend.map((point) => point.listens)}
            height={180}
            label="Listens per month over the sample year"
            class="mt-6"
          />
        </section>

        <section class="rounded-tile bg-surface p-pad">
          <h2 class="text-card-title font-semibold text-ink">Top artists</h2>
          <ol class="mt-3 grid gap-3">
            <For each={insights.topArtists}>
              {(artist, index) => (
                <li class="flex items-center gap-3">
                  <span class="w-4 font-mono text-small text-mute">
                    {index() + 1}
                  </span>
                  <span class="min-w-0 flex-1 truncate text-body font-semibold text-ink">
                    {artist.name}
                  </span>
                  <span class="shrink-0 font-mono text-mono-data text-mute">
                    {formatCount(artist.listens)} plays
                  </span>
                </li>
              )}
            </For>
          </ol>
        </section>

        <section class="rounded-tile bg-surface p-pad lg:col-span-2">
          <h2 class="text-card-title font-semibold text-ink">Top tracks</h2>
          <ol class="mt-3 grid gap-3">
            <For each={insights.topTracks}>
              {(track, index) => (
                <li class="flex items-center gap-3">
                  <span class="w-4 font-mono text-small text-mute">{index() + 1}</span>
                  <Show when={track.imageUrl}>
                    {(src) => (
                      <CoverImage
                        src={src()}
                        alt=""
                        class="size-10 shrink-0 rounded-control object-cover"
                      />
                    )}
                  </Show>
                  <span class="min-w-0 flex-1">
                    <span class="block truncate text-body font-semibold text-ink">
                      {track.name}
                    </span>
                    <span class="block truncate text-small text-mute">
                      {track.artistNames}
                    </span>
                  </span>
                  <span class="shrink-0 font-mono text-mono-data text-mute">
                    {formatCount(track.listens)} plays
                  </span>
                </li>
              )}
            </For>
          </ol>
        </section>

        <section class="rounded-tile bg-surface p-pad">
          <h2 class="text-card-title font-semibold text-ink">When you listen</h2>
          <Bars
            values={insights.hours}
            highlight={peakHour()}
            height={140}
            label={`Listens by hour of day; busiest at ${peakHour()}:00`}
            class="mt-6"
          />
          <p class="mt-3 text-small text-mute">
            The busiest hour is {peakHour()}:00, and {formatCount(insights.lateNightListens)}{" "}
            plays were late at night.
          </p>
        </section>
      </div>

      <section class="mt-10 flex flex-col gap-5 rounded-tile bg-ink p-7 text-white md:flex-row md:items-center md:justify-between md:p-10">
        <div>
          <h2 class="text-[1.625rem] font-bold tracking-[-0.035em]">
            See your own stats.
          </h2>
          <p class="mt-2 max-w-[52ch] text-[0.9375rem] text-white/70">
            Sign in and turn on history. Your overview fills in as your plays
            sync.
          </p>
        </div>
        <StartActions enabled={props.enabled} sampleLink={false} />
      </section>
    </main>
  );
}
