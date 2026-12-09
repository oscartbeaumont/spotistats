import { For, Show } from "solid-js";

import type { ListeningInsights } from "~/api";
import { formatDayShort, formatMonth } from "~/lib/insights";
import { Bars } from "~/ui/Bars";

/** The ghost bars in the empty state, shaped like a month of listening. */
const ghost = [
  14, 28, 22, 36, 30, 18, 12, 22, 34, 44, 38, 28, 22, 16, 12, 10, 16, 32,
  46, 40, 30, 26, 20, 28, 38, 34, 26, 22, 26, 32,
];

function Legend(props: { items: ReadonlyArray<{ colour: string; label: string }> }) {
  return (
    <ul class="flex flex-wrap items-center gap-x-3 gap-y-1">
      <For each={props.items}>
        {(item) => (
          <li class="flex items-center gap-1.5 text-small text-mute">
            <span class={`size-2 rounded-[2px] ${item.colour}`} aria-hidden="true" />
            {item.label}
          </li>
        )}
      </For>
    </ul>
  );
}

/**
 * Daily listens, current period against the previous one. The two series are
 * index-aligned by the API, so a bar and the faded bar beside it describe the
 * same offset into the period, not the same calendar day.
 */
export function DailyChart(props: {
  insights: ListeningInsights;
  empty: boolean;
  class?: string;
}) {
  const values = () => props.insights.trend.map((bucket) => bucket.listens);
  const previous = () => props.insights.previous?.trend;

  const label = (index: number) => {
    const bucket = props.insights.trend[index]?.bucket;

    if (bucket === undefined) return "";

    return props.insights.trendUnit === "day"
      ? formatDayShort(bucket)
      : formatMonth(bucket);
  };

  const labels = () => props.insights.trend.map((_, index) => label(index));

  const busiest = () => {
    const day = props.insights.busiestDay;

    if (day === null) return undefined;

    return props.insights.trend.findIndex((bucket) => bucket.bucket === day.date);
  };

  const busiestLabel = () => {
    const day = props.insights.busiestDay;

    if (day === null) return "Busiest day";

    return `Busiest day · ${formatDayShort(day.date)}`;
  };

  const last = () => Math.max(0, props.insights.trend.length - 1);
  const middle = () => Math.floor(last() / 2);

  return (
    <section
      class={`min-w-0 rounded-tile bg-surface p-pad ${props.class ?? ""}`}
    >
      <div class="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <h2 class="text-card-title font-semibold text-ink">
          {props.insights.trendUnit === "month" ? "Monthly listens" : "Daily listens"}
        </h2>
        <Show when={!props.empty}>
          <Legend
            items={[
              { colour: "bg-ink", label: "This period" },
              { colour: "bg-prev", label: "Previous" },
              { colour: "bg-cobalt", label: busiestLabel() },
            ]}
          />
        </Show>
      </div>

      <Show
        when={!props.empty}
        fallback={
          <div class="fade-in">
            <div
              aria-hidden="true"
              class="mt-6 flex items-end gap-[3px]"
              style={{ height: "180px" }}
            >
              <For each={ghost}>
                {(height) => (
                  <span
                    class="min-w-0 flex-1 rounded-[2px] bg-prev"
                    style={{ height: `${height}%` }}
                  />
                )}
              </For>
            </div>
            <div class="mt-3 flex flex-wrap items-baseline justify-between gap-2 text-small text-mute">
              <p>No plays to chart yet.</p>
            </div>
          </div>
        }
      >
        <Bars
          values={values()}
          previous={previous()}
          labels={labels()}
          highlight={busiest()}
          height={196}
          label={`Listens per ${props.insights.trendUnit === "month" ? "month" : "day"}, this period and the previous one`}
          class="mt-6"
        />
        <div class="mt-2 flex justify-between font-mono text-[0.6875rem] text-mute">
          <span>{label(0)}</span>
          <span class="hidden sm:inline">{label(Math.floor(last() / 4))}</span>
          <span>{label(middle())}</span>
          <span class="hidden sm:inline">{label(Math.floor((last() * 3) / 4))}</span>
          <span>{label(last())}</span>
        </div>
      </Show>
    </section>
  );
}
