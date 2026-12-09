import { For, createEffect } from "solid-js";

import { retargetBars } from "~/lib/motion";

import { barPercents } from "./charts";

/**
 * The small bar strip inside a Tile. It inherits the tile's text colour, so the
 * bars sit at 40% and the last one is solid.
 *
 * The strip is keyed by index so a range change retargets each bar in place;
 * re-growing the whole tile from the baseline on every range change would make
 * the tiles feel like they reloaded.
 */
export function Sparkline(props: {
  values: readonly number[];
  /** The index drawn solid, usually the highlighted day. */
  highlight?: number;
  class?: string;
}) {
  // A hairline keeps a zero-height day visible in a 40px strip.
  const heights = () =>
    barPercents(props.values).map((height) => (height > 0 ? Math.max(height, 4) : 2));

  const bars: Array<HTMLSpanElement | undefined> = [];
  let drawn: number[] = [];

  createEffect(
    () => heights(),
    (next) => {
      retargetBars(bars, drawn, next, 400);

      drawn = next;
    },
  );

  const highlighted = () => props.highlight ?? props.values.length - 1;

  return (
    <div
      aria-hidden="true"
      class={`flex h-10 items-end justify-start gap-[2px] ${props.class ?? ""}`}
    >
      <For keyed={false} each={heights()}>
        {(height, index) => (
          <span
            ref={(element: HTMLSpanElement) => (bars[index] = element)}
            class={`spark-bar min-h-[2px] w-full max-w-[10px] flex-1 rounded-[2px] ${
              index === highlighted() ? "opacity-100" : "opacity-40"
            } bg-current`}
            style={{ height: `${height()}%`, "--i": index }}
          />
        )}
      </For>
    </div>
  );
}
