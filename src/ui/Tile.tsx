import { Show } from "solid-js";
import type { JSX } from "@solidjs/web";

import { Delta } from "./Delta";
import type { DeltaDirection } from "./deltaFormat";
import { Sparkline } from "./Sparkline";

export type TileTone = "cobalt" | "coral" | "lilac" | "butter";

/** The exact figures a hovered tile reveals, over its sparkline. */
export interface TileTooltip {
  /** A short uppercase heading, like `Listens`. */
  readonly label: string;
  /** The precise breakdown, e.g. `1,734 plays across 42 days`. */
  readonly value: string;
}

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
  /**
   * The final, formatted value as text. A hidden pseudo-element draws it
   * underneath `value`, so the row already has its finished width while the
   * number counts up and the sub text and unit never move. A string `value`
   * is its own target.
   */
  valueTarget?: string;
  sub?: JSX.Element;
  delta?: { value: string; direction: DeltaDirection; label?: string };
  bars?: readonly number[];
  highlight?: number;
  compact?: boolean;
  /**
   * A tile is a picture of a number, not a control: only a tile that acts like
   * a link or button should lift and press.
   */
  interactive?: boolean;
  /**
   * A tile that reveals its exact figures on hover or focus. It lifts like a
   * card but does not press, because reading it is not an action.
   */
  hoverable?: boolean;
  tooltip?: TileTooltip;
  class?: string;
}) {
  const lifts = () => props.interactive === true;
  const hoverable = () => props.hoverable === true;
  const target = () =>
    props.valueTarget ?? (typeof props.value === "string" ? props.value : undefined);

  return (
    <section
      tabindex={hoverable() ? "0" : undefined}
      class={`${lifts() ? "lift press " : ""}${hoverable() ? "lift group " : ""}relative flex min-w-0 flex-col overflow-hidden rounded-tile p-3.5 outline-none md:p-[18px] ${
        tones[props.tone]
      } ${hoverable() ? "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink" : ""} ${props.class ?? ""}`}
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
        {/* One grid cell, two layers: the pseudo-element's final value
            reserves the width and the animated value sits on top of it. The
            target is a pseudo-element, not a hidden copy, so it never adds a
            second number to the DOM's text. */}
        <span
          class={`${target() === undefined ? "" : "relative "}grid text-tile-value`}
          data-value-target={target()}
        >
          {/* With a target, it alone sizes the box and the animated layer is
              painted over it, so a number that starts wider than it ends (a
              range change downwards) cannot push the sub text either. A
              compound value without one still sizes the box itself. */}
          <span
            data-tile-value
            class={`${
              target() === undefined ? "col-start-1 row-start-1" : "absolute inset-0"
            } whitespace-nowrap`}
          >
            {props.value}
          </span>
        </span>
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

      <Show when={hoverable() ? props.tooltip : undefined}>
        {(tip) => (
          <div
            aria-hidden="true"
            class="pointer-events-none absolute inset-x-3 bottom-3 z-10 hidden rounded-control bg-ink px-2.5 py-1.5 text-white opacity-0 shadow-[0_10px_24px_rgb(18_18_18_/_0.2)] transition-opacity duration-[var(--dur-hover)] group-hover:opacity-100 group-focus-visible:opacity-100 md:block"
          >
            <span class="block font-mono text-[0.625rem] uppercase leading-none tracking-[0.08em] text-white/60">
              {tip().label}
            </span>
            <span class="mt-1 block text-small font-semibold leading-tight">
              {tip().value}
            </span>
          </div>
        )}
      </Show>
    </section>
  );
}
