import { Show } from "solid-js";
import type { JSX } from "@solidjs/web";

import { CoverImage } from "~/components/CoverImage";
import { confidenceTone, type ReviewRow } from "~/lib/transfer";
import type { TrackRef } from "~/server/services/model";

/** "3:48" from a duration in milliseconds, or null when it is unknown. */
export function durationLabel(ms: number | null | undefined): string | null {
  if (ms === null || ms === undefined || ms <= 0) return null;

  const total = Math.round(ms / 1000);
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;

  return `${minutes}:${String(seconds).padStart(2, "0")}`;
}

/** The "84%" chip; green at the confident threshold, coral below it. */
export function ConfidenceChip(props: { percent: number; class?: string }) {
  const look = () =>
    confidenceTone(props.percent) === "up"
      ? "bg-up-bg text-up"
      : confidenceTone(props.percent) === "down"
        ? "bg-down-bg text-down"
        : "bg-prev text-mute";

  return (
    <span
      class={`inline-flex shrink-0 items-center rounded-pill px-1.5 py-0.5 font-mono text-mono-data font-medium ${look()} ${props.class ?? ""}`}
      aria-label={`${props.percent}% confidence`}
    >
      {props.percent}%
    </span>
  );
}

/** "Mira Vale · 3:48", the line under a track's title. */
const subtitle = (track: TrackRef): string => {
  const parts = [track.artists.join(", ")];
  const duration = durationLabel(track.durationMs);

  if (duration !== null) parts.push(duration);

  return parts.join(" · ");
};

/** A cover, title and the artist · duration line, used on both sides of a row. */
export function TrackLine(props: {
  track: TrackRef | null;
  /** Replaces the artist line, like "YouTube Music" for a target. */
  sub?: JSX.Element;
  class?: string;
}) {
  return (
    <Show
      when={props.track}
      fallback={
        <div class={`flex min-w-0 items-center gap-3 ${props.class ?? ""}`}>
          <CoverImage
            src={null}
            alt=""
            class="size-10 shrink-0 rounded-control bg-prev object-cover"
          />
          <div class="min-w-0">
            <p class="text-body font-medium text-mute">No match yet</p>
            <p class="text-small text-mute">Nothing scored high enough</p>
          </div>
        </div>
      }
    >
      {(track) => (
        <div class={`flex min-w-0 items-center gap-3 ${props.class ?? ""}`}>
          <CoverImage
            src={track().imageUrl}
            alt=""
            class="size-10 shrink-0 rounded-control bg-prev object-cover"
          />
          <div class="min-w-0">
            <p class="truncate text-body font-medium text-ink">{track().title}</p>
            <p class="truncate text-small text-mute">
              <Show when={props.sub} fallback={subtitle(track())}>
                {props.sub}
              </Show>
            </p>
          </div>
        </div>
      )}
    </Show>
  );
}

/** The source row of a review item, with the target beside it on desktop. */
export function ReviewRowCard(props: {
  row: ReviewRow;
  children: JSX.Element;
  onAccept: () => void;
  onSkip: () => void;
  /** The keyboard shortcut needs a stable hook to move focus between rows. */
  onKeyDown: (event: KeyboardEvent) => void;
  focused: boolean;
  /** The decision was taken; the row is animating out before removal. */
  resolving?: boolean;
}) {
  return (
    <li
      data-review-row
      data-row-key={props.row.itemKey}
      tabindex={props.focused ? 0 : -1}
      onKeyDown={props.onKeyDown}
      class={`border-b border-line px-pad py-4 last:border-b-0 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-cobalt ${
        props.resolving === true ? "collapse-out" : ""
      }`}
    >
      <div class="grid gap-3 md:grid-cols-[minmax(0,1fr)_auto_minmax(0,1.15fr)] md:items-center md:gap-4">
        <TrackLine track={props.row.source} />

        <span class="hidden text-mute md:block" aria-hidden="true">
          →
        </span>

        {props.children}
      </div>

      <div class="mt-3 flex flex-wrap items-center gap-2 md:hidden">
        <button
          type="button"
          onClick={props.onAccept}
          disabled={props.row.chosen === null}
          class="inline-flex h-10 flex-1 items-center justify-center rounded-control bg-cobalt px-4 text-small font-semibold text-white disabled:opacity-40"
        >
          Accept
        </button>
        <button
          type="button"
          onClick={props.onSkip}
          class="inline-flex h-10 flex-1 items-center justify-center rounded-control border border-line bg-surface px-4 text-small font-semibold text-ink"
        >
          Skip
        </button>
      </div>
    </li>
  );
}
