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
import { DateInput } from "@ui-sdk/solid/date-input";
import { Field, FieldLabel } from "@ui-sdk/solid/field";
import { createMemo, createSignal, createUniqueId, For } from "solid-js";
import type { JSX } from "@solidjs/web";

import {
  checkCustomRange,
  customRangeDays,
  customRangeMonth,
  type CustomRangeDraft,
  formatCustomRange,
  type OverviewDateRange,
  shiftIsoMonth,
} from "~/lib/overview";

import { buttonStyles } from "./Button";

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
  "touch-target inline-flex size-9 items-center justify-center rounded-control border-0 bg-transparent p-0 text-mute transition-colors duration-(--dur-hover) hover:bg-prev hover:text-ink data-disabled:pointer-events-none data-disabled:opacity-40 [&::before]:hidden";

/* A phone's single month fills the sheet, up to a 44px target, and shrinks
   with the screen rather than overflowing it at large text sizes. */
const dayCellPhone =
  "[&_:is([data-slot=calendar-day],[data-slot=calendar-weekday])]:w-[min(2.75rem,calc((100vw-2.5rem)/7))] [&_[data-slot=calendar-day]]:h-[min(2.75rem,calc((100vw-2.5rem)/7))]";
const dayCellWide =
  "[&_:is([data-slot=calendar-day],[data-slot=calendar-weekday])]:w-9 [&_[data-slot=calendar-day]]:h-9";

const fieldClass =
  "flex h-auto min-h-11 w-full items-center rounded-control border border-line bg-surface px-3 text-body text-ink has-[:focus-visible]:border-cobalt has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-0";

/**
 * The custom range editor: a From and a To field over a range calendar, a
 * one-line status, and Cancel / Apply.
 *
 * It edits a draft, never the URL. The fields and the calendar write the same
 * two ends, so typing a date moves the calendar and picking days fills the
 * fields. A reversed or half-typed pair stays as entered and the status says
 * why it cannot be applied; nothing is swapped behind the person's back.
 */
export function DateRangeEditor(props: {
  /** The range the editor opens on. Read once, when it mounts. */
  initial: OverviewDateRange;
  /** The reader's local day, the latest day the calendar offers. */
  today: string;
  /** How many months the calendar shows side by side. */
  months: 1 | 2;
  onApply: (range: OverviewDateRange) => void;
  /** Rendered as the Cancel action, so a popup can supply its own Close part. */
  cancel: (className: string) => JSX.Element;
  /** Names the From/To fields' group, linking it to the popup's title. */
  labelledBy?: string;
}) {
  // The editor remounts on every open, so the starting draft is a snapshot.
  const [draft, setDraft] = createSignal<CustomRangeDraft>({
    from: props.initial.from,
    to: props.initial.to,
  });
  const [month, setMonth] = createSignal(
    customRangeMonth(props.initial.to, props.months),
  );

  const check = createMemo(() => checkCustomRange(draft(), props.today));

  /** The calendar only draws a complete, ordered pair. */
  const calendarValue = createMemo<CalendarValue>(() => {
    const result = check();

    return result.ok ? [result.range.from, result.range.to] : null;
  });

  /** A typed end moves the calendar to it, so the grid follows the fields. */
  const showDay = (day: string) => {
    const first = month();
    const last = shiftIsoMonth(first, props.months - 1);
    const target = day.slice(0, 7);

    // Already visible in one of the grids: leave the months where they are.
    if (target >= first && target <= last) return;

    setMonth(target > last ? customRangeMonth(day, props.months) : target);
  };

  const setEnd = (end: "from" | "to", value: string | null) => {
    setDraft((current) => ({ ...current, [end]: value }));
    if (value !== null) showDay(value);
  };

  const pick = (value: CalendarValue) => {
    if (!Array.isArray(value) || value.length !== 2) return;

    const [from, to] = value as [string, string];

    setDraft({ from, to });
  };

  const submit = (event: SubmitEvent) => {
    event.preventDefault();

    const result = check();

    // Enter in a field submits too; an unfinished range just stays put, with
    // the status line already saying what is missing.
    if (!result.ok) return;

    props.onApply(result.range);
  };

  /** The chosen window, or the reason it cannot be applied yet. */
  const status = createMemo(() => {
    const result = check();

    if (!result.ok) return { invalid: true, text: result.message };

    const days = customRangeDays(result.range.from, result.range.to) ?? 0;

    return {
      invalid: false,
      text: `${formatCustomRange(result.range, props.today)} · ${days} day${days === 1 ? "" : "s"}`,
    };
  });

  const statusId = `range-status-${createUniqueId()}`;

  return (
    <form class="flex shrink-0 flex-col gap-4" onSubmit={submit} novalidate>
      <div
        role="group"
        aria-labelledby={props.labelledBy}
        class="grid grid-cols-[repeat(auto-fit,minmax(9.5rem,1fr))] gap-3"
      >
        <Field class="flex min-w-0 flex-col gap-1.5">
          <FieldLabel class="text-small font-medium text-mute">From</FieldLabel>
          <DateInput
            value={draft().from}
            onValueChange={(value) => setEnd("from", value)}
            aria-describedby={statusId}
            class={fieldClass}
          />
        </Field>
        <Field class="flex min-w-0 flex-col gap-1.5">
          <FieldLabel class="text-small font-medium text-mute">To</FieldLabel>
          <DateInput
            value={draft().to}
            onValueChange={(value) => setEnd("to", value)}
            aria-describedby={statusId}
            class={fieldClass}
          />
        </Field>
      </div>

      <Calendar
        mode="range"
        months={props.months}
        pageBy="month"
        value={calendarValue()}
        onValueChange={pick}
        month={month()}
        onMonthChange={(next) => setMonth(next)}
        max={props.today}
        today={props.today}
        monthFormat="long"
        weekdayFormat="two-letter"
        class={`w-full border-0 bg-transparent p-0 ${props.months === 1 ? dayCellPhone : dayCellWide}`}
      >
        <CalendarPrevious class={navClass} aria-label="Previous month">
          {chevron("m15 18-6-6 6-6")}
        </CalendarPrevious>
        <CalendarHeading class="text-body font-semibold text-ink" />
        <CalendarNext class={navClass} aria-label="Next month">
          {chevron("m9 18 6-6-6-6")}
        </CalendarNext>
        <div class="flex justify-center gap-6">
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
      </Calendar>

      <div class="flex flex-wrap items-center justify-between gap-x-4 gap-y-3 border-t border-line pt-4">
        {/* One line that always says something: the chosen window, or why it
            cannot be applied yet. Polite, so typing is not interrupted. */}
        <p
          id={statusId}
          aria-live="polite"
          class={`min-w-0 text-small ${status().invalid ? "text-down" : "text-mute"}`}
        >
          {status().text}
        </p>
        <div class="ml-auto flex items-center gap-2">
          {props.cancel(buttonStyles("secondary", "sm"))}
          <button
            type="submit"
            aria-disabled={check().ok ? undefined : "true"}
            class={buttonStyles("primary", "sm", "aria-disabled:opacity-45")}
          >
            Apply
          </button>
        </div>
      </div>
    </form>
  );
}