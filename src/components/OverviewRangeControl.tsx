import {
  Popover,
  PopoverClose,
  PopoverContent,
  PopoverDescription,
  PopoverTitle,
  PopoverTrigger,
} from "@ui-sdk/solid/popover";
import { createSignal, createUniqueId, onSettled, Show } from "solid-js";

import type { StatsRange } from "~/api";
import {
  defaultCustomRange,
  describeCustomRange,
  formatCustomRange,
  type OverviewDateRange,
  overviewPresetRanges,
} from "~/lib/overview";
import { DateRangeEditor } from "~/ui/DateRangeEditor";
import { Segmented } from "~/ui/Segmented";

function CalendarGlyph() {
  return (
    <svg
      class="size-4 shrink-0"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="1.8"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
    >
      <rect x="3.5" y="5" width="17" height="15.5" rx="2" />
      <path d="M8 3v4M16 3v4M3.5 10h17" />
    </svg>
  );
}

/**
 * The overview's range control: the five presets, and Custom beside them.
 *
 * The presets never move. Custom is a button that opens an editor (an
 * anchored popover on a wide screen, a bottom sheet on a phone) above the
 * page, so opening it cannot change the row's size. The editor works on a
 * draft: Apply commits the dates, and Cancel, Escape or a press outside leave
 * the URL, and therefore the data, exactly as they were.
 *
 * While a custom range is applied, the Custom button carries its dates in the
 * same ink fill the selected preset uses, so the row always says what the
 * numbers below it describe.
 */
export function OverviewRangeControl(props: {
  range: StatsRange;
  /** The committed custom window, or the default one the URL implies. */
  custom: OverviewDateRange;
  today: string;
  onPreset: (range: StatsRange) => void;
  onCustom: (range: OverviewDateRange) => void;
  class?: string;
}) {
  const [open, setOpen] = createSignal(false);
  const [phone, setPhone] = createSignal(false);
  /** Bumped on each open so the editor starts from a fresh draft. */
  const [session, setSession] = createSignal(0);
  const titleId = `custom-range-title-${createUniqueId()}`;
  const descriptionId = `custom-range-dates-${createUniqueId()}`;

  // A phone gets the sheet and a single month; the same breakpoint the share
  // menu uses, since "auto" keys on pointer type and a narrow desktop window
  // would otherwise get a cramped popover.
  onSettled(() => {
    const query = window.matchMedia("(max-width: 767px)");
    const sync = () => setPhone(query.matches);

    sync();
    query.addEventListener("change", sync);

    return () => query.removeEventListener("change", sync);
  });

  const active = () => props.range === "custom";

  /** Opening starts from what is applied, or the 30 days ending today. */
  const initial = (): OverviewDateRange =>
    active() ? props.custom : defaultCustomRange(props.today);

  const changeOpen = (next: boolean) => {
    if (next) setSession((count) => count + 1);
    setOpen(next);
  };

  const apply = (range: OverviewDateRange) => {
    setOpen(false);
    props.onCustom(range);
  };

  const label = () => formatCustomRange(props.custom, props.today);

  return (
    // On a phone the wrapper dissolves into the page's wrapping row: the presets
    // take the first line at full width, and Custom starts the second line
    // beside Rewind, so an applied range never squeezes the presets.
    <div
      class={`flex min-w-0 items-center gap-2 max-md:contents ${props.class ?? ""}`}
    >
      <Segmented
        label="Time range"
        options={overviewPresetRanges}
        value={active() ? null : props.range}
        onValueChange={props.onPreset}
        class="min-w-0 max-md:w-full max-md:[&>[data-slot=segmented-control-item]]:flex-1"
      />

      <Popover
        open={open()}
        onOpenChange={changeOpen}
        presentation={phone() ? "sheet" : "popover"}
      >
        {/* The visible text is the name, so speech and sight agree; the full
            dates are a description rather than a replacement label. */}
        <PopoverTrigger
          aria-describedby={active() ? descriptionId : undefined}
          data-active={active() ? "" : undefined}
          class="press h-auto min-h-10 w-auto shrink-0 gap-2 rounded-control border-line bg-surface px-3.5 text-small font-medium text-mute transition-colors duration-(--dur-hover) hover:bg-surface hover:text-ink data-open:border-mute/40 data-open:text-ink data-active:border-ink data-active:bg-ink data-active:text-white data-active:hover:bg-ink data-active:hover:text-white md:text-body"
        >
          <CalendarGlyph />
          <Show when={active()} fallback={<span>Custom<span class="sr-only"> range</span></span>}>
            <span>
              <span class="sr-only">Custom range: </span>
              <span class="tabular-nums">{label()}</span>
            </span>
          </Show>
        </PopoverTrigger>
        <Show when={active()}>
          <span id={descriptionId} class="sr-only">
            {describeCustomRange(props.custom)}
          </span>
        </Show>

        <PopoverContent
          side="bottom"
          align="end"
          sideOffset={8}
          collisionPadding={16}
          aria-labelledby={titleId}
          class="max-w-none gap-0 rounded-tile border border-line bg-surface p-5 text-ink shadow-[0_24px_60px_rgb(18_18_18/0.18)] data-[presentation=popover]:w-[min(37rem,calc(100vw-2rem))] data-[presentation=sheet]:w-full data-[presentation=sheet]:rounded-b-none data-[presentation=sheet]:border-x-0 data-[presentation=sheet]:border-b-0 data-[presentation=sheet]:px-4 data-[presentation=sheet]:pb-[calc(1rem+var(--safe-bottom))]"
        >
          <Show when={phone()}>
            <div class="mx-auto mb-4 h-1 w-9 rounded-pill bg-line" aria-hidden="true" />
          </Show>
          <div class="mb-4 shrink-0">
            <PopoverTitle id={titleId} class="m-0 text-card-title font-semibold text-ink">
              Custom range
            </PopoverTitle>
            <PopoverDescription class="mt-1 text-small text-mute">
              Pick the first and last day, or type them.
            </PopoverDescription>
          </div>
          <Show when={session()} keyed>
            <DateRangeEditor
              initial={initial()}
              today={props.today}
              months={phone() ? 1 : 2}
              labelledBy={titleId}
              onApply={apply}
              cancel={(className) => (
                <PopoverClose class={className}>Cancel</PopoverClose>
              )}
            />
          </Show>
        </PopoverContent>
      </Popover>
    </div>
  );
}