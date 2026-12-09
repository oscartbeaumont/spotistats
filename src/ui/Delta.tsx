import type { DeltaDirection } from "./deltaFormat";

export type DeltaTone = "plain" | "on-color";

const look: Record<DeltaDirection, string> = {
  up: "bg-up-bg text-up",
  down: "bg-down-bg text-down",
  flat: "bg-prev text-mute",
};

// An ink wash works on every tile tone: it darkens cobalt enough for white
// text to clear 4.5:1, and leaves ink text on the light tones untouched.
const onColor = "bg-ink/10 text-current";

/**
 * The mono change chip. On a colour tile the direction still decides the
 * wording, but the chip takes its tone from the tile so the palette's
 * text/background pairings stay the only ones on the page.
 */
export function Delta(props: {
  /** The already-formatted text, like `+12.4%` or `42 plays`. */
  value: string;
  direction: DeltaDirection;
  tone?: DeltaTone;
  /** The full sentence a screen reader hears, when the chip is terse. */
  label?: string;
  class?: string;
}) {
  return (
    <span
      class={`inline-flex items-center rounded-pill px-1.5 py-0.5 font-mono text-mono-data font-medium tabular-nums ${
        props.tone === "on-color" ? onColor : look[props.direction]
      } ${props.class ?? ""}`}
    >
      <span aria-hidden="true">{props.value}</span>
      <span class="sr-only">{props.label ?? props.value}</span>
    </span>
  );
}
