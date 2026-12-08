import { For, Show, createEffect } from "solid-js";

import { pulseOnce, retargetBars } from "~/lib/motion";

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
 *
 * Bars are keyed by index rather than by value, so a range change keeps the
 * nodes and retargets their `scaleY` from the height they had (motion.ts ->
 * retargetBars). Only the first render grows them from the baseline.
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

  const currentBars: Array<HTMLSpanElement | undefined> = [];
  const previousBars: Array<HTMLSpanElement | undefined> = [];

  let drawnCurrent: number[] = [];
  let drawnPrevious: number[] = [];
  let drawnHighlight: number | undefined;

  createEffect(
    () => pairs(),
    (rows) => {
      const highlight = props.highlight;
      const nextCurrent = rows.map((row) => row.current);
      const nextPrevious = rows.map((row) => row.previous);
      const first = drawnHighlight === undefined;
      const moved = highlight !== drawnHighlight;

      retargetBars(currentBars, drawnCurrent, nextCurrent);
      retargetBars(previousBars, drawnPrevious, nextPrevious);

      // A new busiest day reads as a change even when its height barely moves.
      if (!first && moved && highlight !== undefined) {
        const bar = currentBars[highlight];

        if (bar !== undefined && (nextCurrent[highlight] ?? 0) > 0) {
          pulseOnce(bar);
        }
      }

      drawnCurrent = nextCurrent;
      drawnPrevious = nextPrevious;
      drawnHighlight = highlight;
    },
  );

  return (
    <div
      role="img"
      aria-label={props.label}
      class={`flex items-end gap-[3px] ${props.class ?? ""}`}
      style={{ height: `${props.height ?? 180}px` }}
    >
      <For keyed={false} each={pairs()}>
        {(pair, index) => (
          <div class="flex h-full flex-1 items-end justify-center gap-[2px]">
            <Show when={props.previous !== undefined}>
              <span
                ref={(element: HTMLSpanElement) => (previousBars[index] = element)}
                class="bar w-full max-w-[18px] rounded-[2px] bg-prev"
                style={{ height: `${pair().previous}%`, "--i": index * 2 }}
              />
            </Show>
            <span
              ref={(element: HTMLSpanElement) => (currentBars[index] = element)}
              class={`bar w-full max-w-[18px] rounded-[2px] ${
                index === props.highlight
                  ? "bg-cobalt"
                  : toneClass[props.tone ?? "ink"]
              }`}
              style={{
                height: `${pair().current}%`,
                "--i": index * 2 + (props.previous === undefined ? 0 : 1),
              }}
            />
          </div>
        )}
      </For>
    </div>
  );
}
