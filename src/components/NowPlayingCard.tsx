import { Show, createEffect, createSignal, onSettled } from "solid-js";

import type { ServiceId } from "~/api";
import { updateNowPlayingVisible } from "~/client/nowPlaying";
import { CoverImage } from "~/components/CoverImage";
import { formatPlaybackTime } from "~/lib/landing";
import { ProgressBar } from "~/ui/ProgressBar";
import { serviceLabel } from "~/ui/services";

/**
 * The ink now-playing card.
 *
 * It is the one live-feeling piece in the app: a butter equaliser, the cover,
 * the track and its progress. The landing page fills it with a fixture; the
 * overview fills it from `/api/now-playing` (T29). A missing cover shows a warm
 * gradient rather than a broken image, which is also what the landing fixture
 * draws.
 */
export function NowPlayingCard(props: {
  service: ServiceId;
  title: string;
  artist: string;
  /** The smaller line after the artist, like `42 plays this month`. */
  meta?: string;
  imageUrl?: string | null;
  progressMs?: number;
  durationMs?: number;
  playing?: boolean;
  class?: string;
}) {
  const duration = () => Math.max(0, props.durationMs ?? 0);

  /**
   * The poll is every 15 seconds, so the bar is pushed forward locally once a
   * second in between; each push lands exactly as the last one finishes, which
   * reads as a bar moving at playback speed rather than stepping. A track
   * change (or a fresh poll) resets the offset.
   */
  const tickMs = 1000;
  const [ticked, setTicked] = createSignal(0);

  createEffect(
    () => props.progressMs,
    () => {
      setTicked(0);
    },
  );

  onSettled(() => {
    const timer = window.setInterval(() => {
      // Only a genuinely playing track advances; a fixture with no playing
      // prop stays a still picture.
      if (props.playing === true) setTicked((value) => value + tickMs);
    }, tickMs);

    return () => window.clearInterval(timer);
  });

  /*
   * The phone's mini player must not repeat the card while the card is on
   * screen. The card owns the answer because it is the element that scrolls;
   * the shell only reads the signal.
   */
  let card: HTMLElement | undefined;

  onSettled(() => {
    if (card === undefined || typeof IntersectionObserver === "undefined") {
      return;
    }

    const observer = new IntersectionObserver((entries) => {
      const entry = entries.at(-1);

      if (entry !== undefined) updateNowPlayingVisible(entry.isIntersecting);
    });

    observer.observe(card);

    return () => {
      observer.disconnect();
      updateNowPlayingVisible(false);
    };
  });

  const progress = () =>
    Math.min(Math.max(0, (props.progressMs ?? 0) + ticked()), duration());
  const percent = () =>
    duration() === 0 ? null : (progress() / duration()) * 100;

  return (
    <section
      ref={(element) => (card = element)}
      class={`flex min-w-0 flex-col rounded-tile bg-ink p-3.5 text-white md:p-5 ${props.class ?? ""}`}
      aria-label="Now playing"
    >
      <header class="flex items-center justify-between gap-3">
        <p class="flex items-center gap-1.5 text-small font-semibold text-butter">
          <Show when={props.playing ?? true}>
            <span
              class="flex h-3.5 w-3.5 items-end justify-between gap-[2px]"
              aria-hidden="true"
            >
              <span class="equaliser-bar h-full w-[2px] rounded-pill bg-current" />
              <span class="equaliser-bar h-full w-[2px] rounded-pill bg-current" />
              <span class="equaliser-bar h-full w-[2px] rounded-pill bg-current" />
            </span>
          </Show>
          Now playing
        </p>
        <span class="rounded-pill border border-white/20 px-2 py-0.5 text-[0.6875rem] text-white/70">
          via {serviceLabel(props.service)}
        </span>
      </header>

      {/* A track change cross-fades the cover and the words rather than
          swapping them mid-glance; the bar and the times below keep moving. */}
      <Show keyed when={`${props.service}|${props.title}|${props.artist}`}>
        {(track) => (
          <div data-track={track} class="fade-in mt-3.5 flex min-w-0 items-center gap-3.5">
            <Show
              when={props.imageUrl}
              fallback={
                <span
                  aria-hidden="true"
                  class="size-14 shrink-0 rounded-control bg-[linear-gradient(135deg,#F2A65A_0%,#7B3F61_100%)]"
                />
              }
            >
              {(src) => (
                <CoverImage
                  src={src()}
                  alt=""
                  priority
                  class="size-14 shrink-0 rounded-control object-cover"
                />
              )}
            </Show>
            <div class="min-w-0 flex-1">
              <p class="truncate text-[1.0625rem] font-bold tracking-[-0.02em]">
                {props.title}
              </p>
              <p class="mt-0.5 truncate text-small text-white/70">
                {props.artist}
                <Show when={props.meta}>{(meta) => <> · {meta()}</>}</Show>
              </p>
            </div>
          </div>
        )}
      </Show>

      {/* A new track gets a fresh bar, which paints at its own position
          instead of sliding there from the last track's. */}
      <Show keyed when={`${props.service}|${props.title}|${props.artist}`}>
        {(_track) => (
          <ProgressBar
            value={percent()}
            label={`${props.title} progress`}
            tone="light"
            durationMs={tickMs}
            linear
            class="mt-3.5"
          />
        )}
      </Show>
      <div class="mt-1.5 flex justify-between font-mono text-[0.6875rem] text-white/50">
        <span>{formatPlaybackTime(progress())}</span>
        <span>{formatPlaybackTime(duration())}</span>
      </div>
    </section>
  );
}
