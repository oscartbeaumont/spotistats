import {
  DatePicker,
  DatePickerContent,
  DatePickerHint,
  DatePickerInput,
  DatePickerTrigger,
  type DatePickerValue,
} from "@ui-sdk/solid/date-picker";
import { createMemo } from "solid-js";

/**
 * The overview's custom range: two inline date fields and one calendar popup.
 *
 * ui-sdk owns the typing, the locale, the calendar and the range ordering, so
 * an end before the start is invalid rather than silently swapped. The value
 * stays controlled by the URL: a complete range calls `onChange`, and the
 * page writes the new dates back to the query string.
 */
export function DateRangeControl(props: {
  from: string;
  to: string;
  onChange: (range: { from: string; to: string }) => void;
  /** Names the group and both fields for screen readers. */
  label?: string;
  class?: string;
}) {
  const value = createMemo<DatePickerValue>(() => [props.from, props.to]);

  const change = (next: DatePickerValue) => {
    if (next === null || typeof next === "string") return;
    if (next[0] === props.from && next[1] === props.to) return;

    props.onChange({ from: next[0], to: next[1] });
  };

  return (
    <div
      role="group"
      aria-label={props.label ?? "Custom date range"}
      class={props.class}
    >
      <DatePicker
        mode="range"
        value={value()}
        onValueChange={change}
        class="w-auto max-w-full"
      >
        <div class="flex flex-wrap items-center gap-1.5">
          <span class="text-small text-mute">From</span>
          <DatePickerInput
            aria-label={`${props.label ?? "Custom range"} from date`}
            placeholder="From"
            class="h-9 w-[7.5rem] text-small"
          />
          <span class="text-small text-mute">to</span>
          <DatePickerInput
            end
            aria-label={`${props.label ?? "Custom range"} to date`}
            placeholder="To"
            class="h-9 w-[7.5rem] text-small"
          />
          <DatePickerTrigger
            aria-label="Choose custom dates"
            class="size-9 shrink-0 rounded-control border border-line bg-surface p-0 text-mute hover:border-mute/40 hover:bg-prev/50 hover:text-ink"
          />
        </div>
        <DatePickerHint class="sr-only" />
        <DatePickerContent />
      </DatePicker>
    </div>
  );
}
