import {
  Calendar,
  CalendarDay,
  CalendarGrid,
  CalendarHeading,
  CalendarNext,
  CalendarPrevious,
  CalendarWeekday,
  CalendarWeekdays,
  CalendarWeeks,
  type CalendarValue,
} from "@ui-sdk/solid/calendar";
import { createEffect, createMemo, createSignal, For } from "solid-js";

import {
  customRangeDays,
  customRangeMonth,
  formatCustomRange,
  type OverviewDateRange,
  shiftIsoMonth,
} from "~/lib/overview";
import { prefersReducedMotion } from "~/lib/motion";

const easeOut = "cubic-bezier(0.2, 0.8, 0.2, 1)";

const chevron = (path: string) => (
  <svg
    class="size-4"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    stroke-width="2"
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
  >
    <path d={path} />
  </svg>
);

const navClass =
  "touch-target inline-flex size-9 items-center justify-center rounded-control border-0 bg-transparent p-0 text-mute transition-colors duration-(--dur-hover) hover:bg-prev hover:text-ink data-disabled:pointer-events-none data-disabled:opacity-30 [&::before]:hidden";

/**
 * A range calendar that commits as soon as the second day is picked: no
 * fields, no Apply. Months slide in the direction they turn, and the range
 * it shows can change from outside (a hovered preset) and the grid follows.
 */
export function RangeCalendar(props: {
  /** The range to draw; `null` draws none (All time, or nothing yet). */
  value: OverviewDateRange | null;
  today: string;
  months: 1 | 2;
  onCommit: (range: OverviewDateRange) => void;
  /** What the status line says when there is no range to describe. */
  emptyStatus?: string;
  class?: string;
}) {
  let grids: HTMLDivElement | undefined;
  let heading: HTMLElement | undefined;

  const [month, setMonth] = createSignal(
    customRangeMonth(props.value?.to ?? props.today, props.months),
  );
  const [anchor, setAnchor] = createSignal<string | null>(null);

  const turn = (next: string) => {
    const current = month();

    if (next === current) return;

    setMonth(next);

    if (prefersReducedMotion()) return;

    const direction = next > current ? 1 : -1;
    const distance = Math.min(48, 16 * Math.abs(monthsBetween(current, next)));

    grids?.animate(
      [
        { transform: `translateX(${direction * distance}px)`, opacity: 0 },
        { transform: "none", opacity: 1 },
      ],
      { duration: 260, easing: easeOut },
    );
    heading?.animate([{ opacity: 0 }, { opacity: 1 }], {
      duration: 200,
      easing: easeOut,
    });
  };

  // A range set from outside (a hovered preset) brings its end into view.
  createEffect(
    () => props.value?.to,
    (to) => {
      if (to === undefined) return;

      const first = month();
      const last = shiftIsoMonth(first, props.months - 1);
      const target = to.slice(0, 7);

      if (target >= first && target <= last) return;

      turn(customRangeMonth(to, props.months));
    },
  );

  const value = createMemo<CalendarValue>(() =>
    props.value === null ? null : [props.value.from, props.value.to],
  );

  const pick = (next: CalendarValue) => {
    if (!Array.isArray(next) || next.length !== 2) return;

    const [from, to] = next as [string, string];

    props.onCommit({ from, to });
  };

  const status = () => {
    if (anchor() !== null) return "Now pick the last day";
    if (props.value === null) return props.emptyStatus ?? "Pick the first day";

    const days = customRangeDays(props.value.from, props.value.to) ?? 0;

    return `${formatCustomRange(props.value, props.today)} · ${days} day${days === 1 ? "" : "s"}`;
  };

  return (
    <div class={`range-cal flex flex-col gap-3 ${props.class ?? ""}`}>
      <Calendar
        mode="range"
        months={props.months}
        pageBy="month"
        value={value()}
        onValueChange={pick}
        onAnchorChange={(next) => setAnchor(next)}
        month={month()}
        onMonthChange={(next) => turn(next)}
        max={props.today}
        today={props.today}
        fixedWeeks
        showOutsideDays={false}
        monthFormat="long"
        weekdayFormat="two-letter"
        data-months={props.months}
        class="w-full border-0 bg-transparent p-0"
      >
        <CalendarPrevious class={navClass} aria-label="Previous month">
          {chevron("m15 18-6-6 6-6")}
        </CalendarPrevious>
        <CalendarHeading
          ref={(element: HTMLElement) => (heading = element)}
          class="text-body font-semibold text-ink"
        />
        <CalendarNext class={navClass} aria-label="Next month">
          {chevron("m9 18 6-6-6-6")}
        </CalendarNext>
        <div class="overflow-hidden">
          <div
            ref={(element: HTMLDivElement) => (grids = element)}
            class="flex justify-center gap-6"
          >
            <For each={Array.from({ length: props.months }, (_, index) => index)}>
              {(offset) => (
                <CalendarGrid offset={offset}>
                  <CalendarWeekdays>
                    {(index) => <CalendarWeekday index={index} />}
                  </CalendarWeekdays>
                  <CalendarWeeks>
                    {(cell) => <CalendarDay value={cell.date} />}
                  </CalendarWeeks>
                </CalendarGrid>
              )}
            </For>
          </div>
        </div>
      </Calendar>
      <p aria-live="polite" class="m-0 text-center text-small text-mute tabular-nums">
        {status()}
      </p>
    </div>
  );
}

const monthIndex = (month: string) =>
  Number(month.slice(0, 4)) * 12 + Number(month.slice(5, 7));

function monthsBetween(a: string, b: string): number {
  return monthIndex(b) - monthIndex(a);
}