import { For } from "solid-js";

import type { ListeningInsights } from "~/api";
import { barPercents } from "~/ui/charts";

/** A compact clock label for the chart's five axis ticks. */
const hourLabel = (hour: number) => {
  const value = ((hour % 24) + 24) % 24;

  if (value === 0) return "12am";
  if (value === 12) return "12pm";

  return `${value % 12 === 0 ? 12 : value % 12}${value < 12 ? "am" : "pm"}`;
};

/**
 * The hour-of-day distribution. It uses the same flex bars as the daily chart
 * but keeps its own markup: 24 fixed hours, five fixed labels, and the busiest
 * hour drawn in cobalt.
 */
export function HourChart(props: {
  insights: ListeningInsights;
  empty: boolean;
  class?: string;
}) {
  const values = () => props.insights.hours;
  const heights = () => barPercents(values());
  const peak = () => {
    let best: number | null = null;

    for (const [index, value] of values().entries()) {
      if (value > 0 && (best === null || value > (values()[best] ?? 0))) best = index;
    }

    return best;
  };

  /**
   * The legend's two colours are on the chart: the peak hour is cobalt, the
   * late evening (10 and 11pm) is lilac, and the quiet small hours are the
   * pale previous-period tone, as the reference draws them.
   */
  const barTone = (hour: number) => {
    if (hour === peak()) return "bg-cobalt";
    if (hour === 22 || hour === 23) return "bg-lilac";
    if (hour <= 4) return "bg-prev";

    return "bg-ink";
  };

  const afterTen = () => {
    const total = props.insights.totals.listens;

    if (total === 0) return 0;

    return Math.round((props.insights.lateNightListens / total) * 100);
  };

  return (
    <section class={`min-w-0 rounded-tile bg-surface p-pad ${props.class ?? ""}`}>
      <h2 class="text-card-title font-semibold text-ink">When you listen</h2>

      <ul class="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-small text-mute">
        <li class="flex items-center gap-1.5">
          <span class="size-2 rounded-[2px] bg-cobalt" aria-hidden="true" />
          {peak() === null ? "No peak yet" : `Peak ${hourLabel(peak() ?? 0)}`}
        </li>
        <li class="flex items-center gap-1.5">
          <span class="size-2 rounded-[2px] bg-lilac" aria-hidden="true" />
          {props.empty ? "After 10pm" : `After 10pm · ${afterTen()}%`}
        </li>
      </ul>

      <div
        role="img"
        aria-label={`Listens by hour of day, ${values().length} hours`}
        class="mt-6 flex items-end gap-[3px]"
        style={{ height: "196px" }}
      >
        <For each={heights()}>
          {(height, index) => (
            <span
              class={`bar w-full flex-1 rounded-[2px] ${barTone(index())} ${
                props.empty ? "opacity-0" : ""
              }`}
              style={{
                height: `${height > 0 ? Math.max(height, 3) : 0}%`,
                "--i": index(),
              }}
            />
          )}
        </For>
      </div>

      <div class="mt-2 flex justify-between font-mono text-[11px] text-mute">
        <For each={[0, 6, 12, 18, 23]}>
          {(hour) => <span>{hourLabel(hour)}</span>}
        </For>
      </div>
    </section>
  );
}
