import {
  For,
  Show,
  createEffect,
  createSignal,
  onCleanup,
} from "solid-js";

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

const numberFormat = new Intl.NumberFormat("en-US");

/** A listen count with the right singular/plural, for a tooltip or a label. */
export function listensLabel(value: number): string {
  const count = Math.max(0, Math.round(value));

  return `${numberFormat.format(count)} ${count === 1 ? "listen" : "listens"}`;
}

/**
 * Where the tooltip sits over a chart, in pixels from the plot's top-left.
 *
 * It follows the hovered bucket horizontally and floats above the taller of
 * the two bars, but is clamped to the plot so a tooltip at either end never
 * pushes out of the card. `translateX(-50%)` is applied by the tooltip itself.
 */
export function chartTooltipPosition(
  index: number,
  count: number,
  geometry: {
    width: number;
    height: number;
    tipWidth: number;
    tipHeight: number;
    barPercent: number;
  },
) {
  const width = Math.max(1, geometry.width);
  const columns = Math.max(1, count);
  const half = Math.min(geometry.tipWidth / 2, width / 2);
  const centre = ((index + 0.5) / columns) * width;
  const x = Math.min(Math.max(centre, half), width - half);

  const percent = Math.min(100, Math.max(0, geometry.barPercent));
  const barTop = geometry.height - (percent / 100) * geometry.height;
  const highest = Math.max(0, geometry.height - geometry.tipHeight - 8);
  const y = Math.min(highest, Math.max(0, barTop - geometry.tipHeight - 8));

  return { x: Math.round(x), y: Math.round(y) };
}

/**
 * Measures a chart plot and the live tooltip, and returns where the tooltip
 * should be. Both charts share it so a tooltip is placed by the same ruler.
 *
 * The returned refs attach the plot and the tooltip; the position tracks the
 * selected bucket, the plotted heights and any resize (including a text-size
 * change, which moves the card's width).
 */
export function createChartTooltip(options: {
  index: () => number | null;
  count: () => number;
  percent: (index: number) => number;
  /** Anything else the card's width depends on (for example its labels). */
  revision?: () => void;
}) {
  const [position, setPosition] = createSignal({ x: 0, y: 0 });
  const [resize, setResize] = createSignal(0);
  const [plot, setPlot] = createSignal<HTMLDivElement>();
  const [tip, setTip] = createSignal<HTMLDivElement>();

  createEffect(
    () => {
      const index = options.index();

      return {
        index,
        count: options.count(),
        percent: index === null ? 0 : options.percent(index),
        plot: plot(),
        tip: tip(),
        // A resize only changes measurements; reading it re-runs the effect.
        resize: resize(),
        revision: options.revision?.(),
      };
    },
    (state) => {
      const area = state.plot;

      if (state.index === null || area === undefined) return;

      const width = area.clientWidth;
      const height = area.clientHeight;

      if (width === 0 || height === 0) return;

      const card = state.tip;

      setPosition(
        chartTooltipPosition(state.index, state.count, {
          width,
          height,
          tipWidth: card?.offsetWidth ?? 0,
          tipHeight: card?.offsetHeight ?? 0,
          barPercent: state.percent,
        }),
      );
    },
  );

  // The plot's width and the card's own width (text size, a longer label)
  // both change the clamp, so follow either.
  const observe = (element: HTMLDivElement | undefined) => {
    if (element === undefined || typeof ResizeObserver === "undefined") return;

    const observer = new ResizeObserver(() => setResize((value) => value + 1));
    observer.observe(element);

    onCleanup(() => observer.disconnect());
  };

  createEffect(() => plot(), observe);
  createEffect(() => tip(), observe);

  return { position, plot: setPlot, tip: setTip };
}

/**
 * The invisible column of hit areas over a chart. Hovering, focusing or tapping
 * a column reports its bucket to the chart, which draws the highlight and the
 * tooltip.
 *
 * The columns are real buttons with the bucket's value as their name, so a
 * keyboard or screen-reader user gets the same points as the pointer. Only one
 * is in the tab order at a time; arrow keys walk the series.
 */
export function ChartHitLayer(props: {
  labels: readonly string[];
  onActive: (index: number | null) => void;
  gap?: number;
  class?: string;
}) {
  const [hovered, setHovered] = createSignal<number | null>(null);
  const [focused, setFocused] = createSignal<number | null>(null);
  const [pinned, setPinned] = createSignal<number | null>(null);

  const buttons: Array<HTMLButtonElement | undefined> = [];
  let layer: HTMLDivElement | undefined;

  const inRange = (index: number | null): index is number =>
    index !== null && index >= 0 && index < props.labels.length;

  const selected = () => {
    const index = hovered() ?? focused() ?? pinned();

    return inRange(index) ? index : null;
  };

  // The chart owns the highlight and tooltip; this layer only says which point
  // is under the pointer, focus or the last tap.
  createEffect(
    () => selected(),
    (index) => {
      props.onActive(index);
    },
  );

  const move = (to: number) => {
    const length = props.labels.length;

    if (length === 0) return;

    const next = ((to % length) + length) % length;

    buttons[next]?.focus();
    setFocused(next);
  };

  return (
    <div
      ref={(element) => (layer = element)}
      class={`chart-hits absolute inset-0 grid ${props.class ?? ""}`}
      style={{
        "grid-template-columns": `repeat(${props.labels.length}, minmax(0, 1fr))`,
        gap: `${props.gap ?? 3}px`,
      }}
      onPointerLeave={() => setHovered(null)}
      onFocusOut={(event) => {
        const next = event.relatedTarget;

        if (!(next instanceof Node) || !layer?.contains(next)) setFocused(null);
      }}
    >
      <For each={props.labels.map((_, index) => index)}>
        {(index) => (
          <button
            ref={(element) => (buttons[index] = element)}
            type="button"
            class="chart-hit"
            tabindex={index === (focused() ?? 0) ? 0 : -1}
            aria-label={props.labels[index] ?? ""}
            onPointerEnter={() => setHovered(index)}
            onPointerUp={(event) => {
              // A tap pins the tooltip after the finger lifts; a mouse click
              // does not, because moving away already dismisses it.
              if (event.pointerType !== "mouse") {
                setPinned(pinned() === index ? null : index);
              }
            }}
            onFocus={() => {
              setHovered(null);
              setFocused(index);
            }}
            onKeyDown={(event) => {
              if (event.key === "ArrowRight" || event.key === "ArrowDown") {
                event.preventDefault();
                move(index + 1);
              } else if (event.key === "ArrowLeft" || event.key === "ArrowUp") {
                event.preventDefault();
                move(index - 1);
              } else if (event.key === "Home") {
                event.preventDefault();
                move(0);
              } else if (event.key === "End") {
                event.preventDefault();
                move(props.labels.length - 1);
              } else if (event.key === "Escape") {
                setPinned(null);
                setHovered(null);
                event.currentTarget.blur();
              }
            }}
          />
        )}
      </For>
    </div>
  );
}

/**
 * The chart tooltip: a dark card in the design system's ink, with a mono
 * bucket label over a semibold value. `inline` puts them on one line, as the
 * hour chart reads ("10am · 42 listens").
 */
export function ChartTooltip(props: {
  x: number;
  y: number;
  label: string;
  value: string;
  previous?: string;
  inline?: boolean;
  setRef?: (element: HTMLDivElement) => void;
}) {
  return (
    <div
      ref={props.setRef}
      aria-hidden="true"
      class="chart-tip pointer-events-none absolute left-0 top-0"
      style={{
        transform: `translate3d(${props.x}px, ${props.y}px, 0) translateX(-50%)`,
      }}
    >
      <div class="chart-tip-card rounded-control bg-ink px-2.5 py-1.5 text-white">
        <Show
          when={props.inline}
          fallback={
            <>
              <span class="block font-mono text-[0.625rem] leading-none tracking-[0.08em] whitespace-nowrap text-white/60 uppercase">
                {props.label}
              </span>
              <span class="mt-1 block text-small font-semibold leading-none whitespace-nowrap">
                {props.value}
              </span>
              <Show when={props.previous}>
                {(previous) => (
                  <span class="mt-0.5 block text-[0.6875rem] leading-none whitespace-nowrap text-white/55">
                    {previous()}
                  </span>
                )}
              </Show>
            </>
          }
        >
          <span class="flex items-baseline gap-1.5 whitespace-nowrap">
            <span class="font-mono text-[0.625rem] tracking-[0.08em] text-white/60 uppercase">
              {props.label}
            </span>
            <span class="text-white/40" aria-hidden="true">
              ·
            </span>
            <span class="text-small font-semibold leading-none">
              {props.value}
            </span>
          </span>
        </Show>
      </div>
    </div>
  );
}

/**
 * A flex-based bar chart: no chart library, no SVG. The current period is ink
 * and, when a previous period is given, sits beside it in `--color-prev`.
 *
 * Bars are keyed by index rather than by value, so a range change keeps the
 * nodes and retargets their `scaleY` from the height they had (motion.ts ->
 * retargetBars). Only the first render grows them from the baseline.
 *
 * With `labels`, the chart also becomes a set of focusable points: hovering,
 * focusing or tapping a column lifts its bars and shows a tooltip with the
 * exact value and the previous period's value.
 */
export function Bars(props: {
  values: readonly number[];
  previous?: readonly number[];
  /** The index drawn in cobalt, for "busiest day". */
  highlight?: number;
  height?: number;
  tone?: BarTone;
  label: string;
  /** Bucket labels, in the same order as `values`; enables interaction. */
  labels?: readonly string[];
  /** Formats a bucket's value in the tooltip; counts by default. */
  formatValue?: (value: number) => string;
  class?: string;
}) {
  const pairs = () => barPairs(props.values, props.previous ?? []);
  const interactive = () => props.labels !== undefined;
  const [active, setActive] = createSignal<number | null>(null);

  const valueText = (value: number) =>
    props.formatValue?.(value) ?? listensLabel(value);

  const points = () => {
    const labels = props.labels;

    if (labels === undefined) return [];

    return pairs().map((_, index) => {
      const label = labels[index];
      const current = valueText(props.values[index] ?? 0);
      const previous = props.previous?.[index];
      const head = label === undefined ? current : `${label} · ${current}`;

      return previous === undefined
        ? head
        : `${head}, previous ${valueText(previous)}`;
    });
  };

  const activePoint = () => {
    const index = active();

    if (index === null) return undefined;

    const label = props.labels?.[index];

    if (label === undefined) return undefined;

    const previous = props.previous?.[index];

    return {
      label,
      value: valueText(props.values[index] ?? 0),
      previous:
        previous === undefined ? undefined : `Previous · ${valueText(previous)}`,
    };
  };

  const tooltip = createChartTooltip({
    index: active,
    count: () => pairs().length,
    percent: (index) => {
      const pair = pairs()[index];

      return Math.max(pair?.current ?? 0, pair?.previous ?? 0);
    },
    revision: () => props.labels,
  });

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
      ref={tooltip.plot}
      class={`chart-plot relative ${props.class ?? ""}`}
      data-active={active() === null ? undefined : String(active())}
    >
      <div
        role="img"
        aria-label={props.label}
        class="flex items-end gap-[3px]"
        style={{ height: `${props.height ?? 180}px` }}
      >
        <For keyed={false} each={pairs()}>
          {(pair, index) => (
            <div class="flex h-full flex-1 items-end justify-center gap-[2px]">
              <Show when={props.previous !== undefined}>
                <span
                  ref={(element: HTMLSpanElement) => (previousBars[index] = element)}
                  class="bar chart-bar w-full max-w-[18px] rounded-[2px] bg-prev"
                  data-active={active() === index ? "" : undefined}
                  style={{ height: `${pair().previous}%`, "--i": index * 2 }}
                />
              </Show>
              <span
                ref={(element: HTMLSpanElement) => (currentBars[index] = element)}
                class={`bar chart-bar w-full max-w-[18px] rounded-[2px] ${
                  index === props.highlight
                    ? "bg-cobalt"
                    : toneClass[props.tone ?? "ink"]
                }`}
                data-active={active() === index ? "" : undefined}
                style={{
                  height: `${pair().current}%`,
                  "--i": index * 2 + (props.previous === undefined ? 0 : 1),
                }}
              />
            </div>
          )}
        </For>
      </div>

      <Show when={interactive() && pairs().length > 0}>
        <ChartHitLayer labels={points()} onActive={setActive} gap={3} />
        <Show when={activePoint()}>
          {(point) => (
            <ChartTooltip
              setRef={tooltip.tip}
              x={tooltip.position().x}
              y={tooltip.position().y}
              label={point().label}
              value={point().value}
              previous={point().previous}
            />
          )}
        </Show>
      </Show>
    </div>
  );
}