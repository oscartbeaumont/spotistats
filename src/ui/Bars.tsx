import { For, Show } from "solid-js";

import { barPairs } from "./charts";

export type BarTone = "ink" | "cobalt" | "coral" | "lilac" | "butter";

const toneClass: Record<BarTone, string> = {
  ink: "bg-ink",
  cobalt: "bg-cobalt",
  coral: "bg-coral",
  lilac: "bg-lilac",
  butter: "bg-butter",
};

/**
 * A flex-based bar chart: no chart library, no SVG. The current period is ink
 * and, when a previous period is given, sits beside it in `--color-prev`.
 */
export function Bars(props: {
  values: readonly number[];
  previous?: readonly number[];
  /** The index drawn in cobalt, for "busiest day". */
  highlight?: number;
  height?: number;
  tone?: BarTone;
  label: string;
  class?: string;
}) {
  const pairs = () => barPairs(props.values, props.previous ?? []);

  return (
    <div
      role="img"
      aria-label={props.label}
      class={`flex items-end gap-[3px] ${props.class ?? ""}`}
      style={{ height: `${props.height ?? 180}px` }}
    >
      <For each={pairs()}>
        {(pair, index) => (
          <div class="flex h-full flex-1 items-end justify-center gap-[2px]">
            <Show when={props.previous !== undefined}>
              <span
                class={`bar w-full max-w-[18px] rounded-[2px] bg-prev`}
                style={{ height: `${pair.previous}%`, "--i": index() * 2 }}
              />
            </Show>
            <span
              class={`bar w-full max-w-[18px] rounded-[2px] ${
                index() === props.highlight ? "bg-cobalt" : toneClass[props.tone ?? "ink"]
              }`}
              style={{
                height: `${pair.current}%`,
                "--i": index() * 2 + (props.previous === undefined ? 0 : 1),
              }}
            />
          </div>
        )}
      </For>
    </div>
  );
}
