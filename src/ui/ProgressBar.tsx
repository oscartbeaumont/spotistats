import {
  Progress,
  ProgressIndicator,
  ProgressTrack,
} from "@ui-sdk/solid/progress";
import { createEffect } from "solid-js";

import { scaleXFrom } from "~/lib/motion";
import { shouldEaseProgress } from "~/ui/progressMotion";

/** A determinate progress bar; `value: null` sweeps while the total is unknown. */
export function ProgressBar(props: {
  value: number | null;
  /** Names the bar for screen readers when nothing visible labels it. */
  label: string;
  tone?: "ink" | "cobalt" | "light";
  /**
   * How long the fill takes to reach a new value. A live playback bar sets
   * this to its update interval so the movement is continuous, not a step.
   */
  durationMs?: number;
  /** A live bar moves at a constant speed; a job bar eases out. */
  linear?: boolean;
  class?: string;
}) {
  const percent = () =>
    props.value === null ? null : Math.min(100, Math.max(0, props.value));

  let track: HTMLDivElement | undefined;
  // The value the fill was last drawn at. `null` means it has not been drawn
  // yet, so the first value is a starting position rather than a movement.
  let shown: number | null = null;

  // The SDK writes the new value as a width; the transition is a scaleX from
  // the old fraction, which keeps the bar on the compositor (DESIGN.md).
  createEffect(
    () => percent(),
    (next) => {
      if (next === null) return;

      const previous = shown;
      shown = next;

      // A card that mounts mid-track paints its current position directly;
      // only the updates after that are worth easing.
      if (!shouldEaseProgress(previous, next)) return;

      const indicator = track?.querySelector<HTMLElement>(
        '[data-slot="progress-indicator"]',
      );

      if (indicator === null || indicator === undefined) return;

      // After the SDK has written the new width, so the animation starts from
      // the value that was on screen.
      requestAnimationFrame(() => {
        if (indicator.isConnected) {
          scaleXFrom(
            indicator,
            previous,
            next,
            props.durationMs,
            props.linear === true ? "linear" : "ease-out",
          );
        }
      });
    },
  );

  return (
    <Progress
      value={percent() ?? undefined}
      aria-label={props.label}
      class={`block w-full ${props.class ?? ""}`}
    >
      <ProgressTrack
        ref={(element: HTMLDivElement) => (track = element)}
        class={props.tone === "light" ? "bg-white/20" : undefined}
      >
        <ProgressIndicator
          class={
            props.tone === "cobalt"
              ? "bg-cobalt"
              : props.tone === "light"
                ? "bg-white"
                : "bg-ink"
          }
        />
      </ProgressTrack>
    </Progress>
  );
}
