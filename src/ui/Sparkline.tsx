import { For } from "solid-js";

import { barPercents } from "./charts";

/**
 * The small bar strip inside a Tile. It inherits the tile's text colour, so the
 * bars sit at 40% and the last one is solid.
 */
export function Sparkline(props: {
  values: readonly number[];
  /** The index drawn solid, usually the highlighted day. */
  highlight?: number;
  class?: string;
}) {
  const heights = () => barPercents(props.values);
  const highlighted = () => props.highlight ?? props.values.length - 1;

  return (
    <div aria-hidden="true" class={`flex h-10 items-end gap-[2px] ${props.class ?? ""}`}>
      <For each={heights()}>
        {(height, index) => (
          <span
            class={`spark-bar min-h-[2px] flex-1 rounded-[2px] ${
              index() === highlighted() ? "opacity-100" : "opacity-40"
            } bg-current`}
            style={{ height: height > 0 ? `${Math.max(height, 4)}%` : "2px", "--i": index() }}
          />
        )}
      </For>
    </div>
  );
}
