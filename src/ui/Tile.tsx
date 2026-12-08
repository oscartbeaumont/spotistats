import { Show } from "solid-js";
import type { JSX } from "@solidjs/web";

import { Delta } from "./Delta";
import type { DeltaDirection } from "./deltaFormat";
import { Sparkline } from "./Sparkline";

export type TileTone = "cobalt" | "coral" | "lilac" | "butter";

const tones: Record<TileTone, string> = {
  cobalt: "bg-cobalt text-white",
  coral: "bg-coral text-ink",
  lilac: "bg-lilac text-ink",
  butter: "bg-butter text-ink",
};

/**
 * A colour KPI tile: label and delta on top, the value, then the sparkline
 * sitting on the bottom edge. On mobile `compact` drops the sub text and the
 * label size, which keeps the 2×2 grid readable at 390.
 */
export function Tile(props: {
  tone: TileTone;
  /** Usually a string; the public profile swaps the wording per breakpoint. */
  label: JSX.Element;
  /** Usually an `AnimatedNumber`, or a formatted string. */
  value: JSX.Element;
  sub?: JSX.Element;
  delta?: { value: string; direction: DeltaDirection; label?: string };
  bars?: readonly number[];
  highlight?: number;
  compact?: boolean;
  class?: string;
}) {
  return (
    <section
      class={`lift press relative flex min-w-0 flex-col overflow-hidden rounded-tile p-3.5 md:p-[18px] ${
        tones[props.tone]
      } ${props.class ?? ""}`}
    >
      <div class="flex flex-wrap items-start justify-between gap-1 md:gap-2">
        <h2
          class={`font-normal ${props.compact ? "text-small" : "text-small md:text-body"}`}
        >
          {props.label}
        </h2>
        <Show when={props.delta}>
          {(delta) => (
            <Delta
              value={delta().value}
              direction={delta().direction}
              label={delta().label}
              tone="on-color"
            />
          )}
        </Show>
      </div>

      <p class="mt-2 flex flex-wrap items-baseline gap-x-2 font-sans">
        <span class="text-tile-value">{props.value}</span>
        {/* Compact only hides the sub on a phone; the desktop tile keeps it,
            which is how the reference draws the result and landing tiles. */}
        <Show when={props.sub}>
          <span class="hidden text-small opacity-80 md:inline">{props.sub}</span>
        </Show>
      </p>

      <Show
        when={
          props.bars !== undefined && props.bars.length > 0 ? props.bars : undefined
        }
      >
        {(bars) => (
          <Sparkline
            values={bars()}
            highlight={props.highlight}
            class="mt-auto pt-3"
          />
        )}
      </Show>
    </section>
  );
}
