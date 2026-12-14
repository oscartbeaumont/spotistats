import {
  Popover,
  PopoverContent,
  PopoverTitle,
  PopoverTrigger,
} from "@ui-sdk/solid/popover";
import {
  SegmentedControl,
  SegmentedControlIndicator,
  SegmentedControlItem,
} from "@ui-sdk/solid/segmented-control";
import {
  createEffect,
  createSignal,
  createUniqueId,
  For,
  onCleanup,
  onSettled,
  Show,
} from "solid-js";

import type { StatsRange } from "~/api";
import { flipFrom, motionTokens, prefersReducedMotion, scrollBehavior } from "~/lib/motion";
import {
  defaultCustomRange,
  describeCustomRange,
  formatCustomRange,
  type OverviewDateRange,
  overviewPresetRanges,
  presetDateRange,
} from "~/lib/overview";
import { RangeCalendar } from "~/ui/RangeCalendar";
import { segmentedOverflows } from "~/ui/segmentOverflow";

const easeOut = "cubic-bezier(0.2, 0.8, 0.2, 1)";

function CalendarGlyph(props: { class?: string }) {
  return (
    <svg
      class={`size-4 shrink-0 ${props.class ?? ""}`}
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

/** Matches the share menu's breakpoint: a phone gets a sheet and one month. */
function usePhone() {
  const [phone, setPhone] = createSignal(false);

  onSettled(() => {
    const query = window.matchMedia("(max-width: 767px)");
    const sync = () => setPhone(query.matches);

    sync();
    query.addEventListener("change", sync);

    return () => query.removeEventListener("change", sync);
  });

  return phone;
}

/**
 * The overview's range control. The presets and Custom share one segmented
 * control; pressing Custom folds the presets away and the control becomes a
 * date chip with a back arrow, with the calendar under it. Picking the second
 * day applies the range. The back arrow unfolds the presets again, and
 * dismissing the calendar without a pick goes back on its own.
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
  const phone = usePhone();
  const titleId = `range-title-${createUniqueId()}`;
  const [mode, setMode] = createSignal<"presets" | "custom">(
    props.range === "custom" ? "custom" : "presets",
  );
  const [open, setOpen] = createSignal(false);
  let shell: HTMLDivElement | undefined;
  let closeTimer: number | undefined;

  onCleanup(() => window.clearTimeout(closeTimer));

  const active = () => props.range === "custom";

  /** A preset opens the calendar on its own days, so there is a place to start. */
  const calendarValue = (): OverviewDateRange =>
    active()
      ? props.custom
      : (presetDateRange(props.range, props.today) ?? defaultCustomRange(props.today));

  /** Swaps the control's contents and plays the width between the two. */
  const morphTo = (next: "presets" | "custom", then?: () => void) => {
    if (mode() === next) {
      then?.();
      return;
    }

    if (shell === undefined || prefersReducedMotion()) {
      setMode(next);
      then?.();
      return;
    }

    const before = shell.getBoundingClientRect().width;

    // Held at the old width until the new contents are in, so the first
    // painted frame is still the old size.
    shell.style.width = `${before}px`;
    setMode(next);

    requestAnimationFrame(() => {
      if (shell === undefined) return;

      shell.style.width = "";
      const after = shell.getBoundingClientRect().width;

      shell.animate([{ width: `${before}px` }, { width: `${after}px` }], {
        duration: 360,
        easing: easeOut,
      });
      shell.firstElementChild?.animate(
        [
          { opacity: 0, transform: `translateX(${next === "custom" ? 16 : -16}px)` },
          { opacity: 1, transform: "none" },
        ],
        { duration: 300, easing: easeOut, delay: 40, fill: "backwards" },
      );
      then?.();
    });
  };

  const commit = (range: OverviewDateRange) => {
    props.onCustom(range);
    window.clearTimeout(closeTimer);
    // Long enough to see the finished range before the calendar closes.
    closeTimer = window.setTimeout(() => setOpen(false), 380);
  };

  const changeOpen = (next: boolean) => {
    window.clearTimeout(closeTimer);
    setOpen(next);

    if (!next && !active()) morphTo("presets");
  };

  return (
    <div class={`flex min-w-0 items-center gap-2 max-md:w-full ${props.class ?? ""}`}>
      <div
        ref={(element: HTMLDivElement) => (shell = element)}
        class="min-w-0 max-w-full overflow-hidden rounded-control"
      >
        <Show
          when={mode() === "custom"}
          fallback={
            <RangeSegments
              value={props.range}
              onPreset={props.onPreset}
              onCustomPress={() => morphTo("custom", () => setOpen(true))}
            />
          }
        >
          <Popover
            open={open()}
            onOpenChange={changeOpen}
            presentation={phone() ? "sheet" : "popover"}
          >
            <div class="flex w-max items-center gap-[2px] rounded-control border border-line bg-surface p-[3px]">
              <button
                type="button"
                aria-label="Show preset ranges"
                onClick={() => {
                  setOpen(false);
                  morphTo("presets");
                }}
                class="press inline-flex min-h-8 items-center justify-center rounded-[5px] px-2 text-mute transition-colors duration-(--dur-hover) hover:bg-prev hover:text-ink max-md:min-h-10"
              >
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
                  <path d="m15 18-6-6 6-6" />
                </svg>
              </button>
              <PopoverTrigger
                aria-label={
                  active()
                    ? `Custom range, ${describeCustomRange(props.custom)}. Change dates`
                    : "Pick a custom range"
                }
                class="press inline-flex h-auto min-h-8 w-auto items-center gap-2 rounded-[5px] border-0 bg-ink px-3.5 text-body font-medium text-white hover:bg-ink hover:text-white max-md:min-h-10 max-md:text-small"
              >
                <CalendarGlyph />
                <span class="tabular-nums">
                  {active() ? formatCustomRange(props.custom, props.today) : "Pick dates"}
                </span>
                <svg
                  class="size-3.5 opacity-70 transition-transform duration-(--dur-hover) in-data-open:rotate-180"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="2.2"
                  stroke-linecap="round"
                  stroke-linejoin="round"
                  aria-hidden="true"
                >
                  <path d="m6 9 6 6 6-6" />
                </svg>
              </PopoverTrigger>
            </div>

            <PopoverContent
              side="bottom"
              align="start"
              sideOffset={8}
              collisionPadding={16}
              aria-labelledby={titleId}
              class="max-w-none origin-(--transform-origin) gap-0 rounded-tile border border-line bg-surface p-5 text-ink shadow-[0_24px_60px_rgb(18_18_18/0.18)] transition-[opacity,scale,translate] duration-(--dur-enter) ease-(--ease-out) data-[presentation=popover]:w-auto data-[presentation=popover]:data-starting-style:-translate-y-1 data-[presentation=popover]:data-starting-style:scale-97 data-[presentation=popover]:data-starting-style:opacity-0 data-[presentation=popover]:data-ending-style:scale-97 data-[presentation=popover]:data-ending-style:opacity-0 data-[presentation=sheet]:w-full data-[presentation=sheet]:rounded-b-none data-[presentation=sheet]:border-x-0 data-[presentation=sheet]:border-b-0 data-[presentation=sheet]:px-4 data-[presentation=sheet]:pb-[calc(1rem+var(--safe-bottom))] motion-reduce:transition-none"
            >
              <Show when={phone()}>
                <div class="mx-auto mb-4 h-1 w-9 rounded-pill bg-line" aria-hidden="true" />
              </Show>
              <PopoverTitle id={titleId} class="sr-only">
                Custom range
              </PopoverTitle>
              <RangeCalendar
                value={calendarValue()}
                today={props.today}
                months={phone() ? 1 : 2}
                onCommit={commit}
              />
            </PopoverContent>
          </Popover>
        </Show>
      </div>
    </div>
  );
}

/**
 * The five presets and Custom in one segmented control, with the ink pill
 * sliding between them as a transform (DESIGN.md → Motion). Pressing Custom
 * while it is already checked calls `onCustomPress` again, which a radio
 * group would otherwise swallow.
 */
function RangeSegments(props: {
  value: StatsRange;
  onPreset: (range: StatsRange) => void;
  onCustomPress: () => void;
}) {
  let control: HTMLDivElement | undefined;
  let observer: ResizeObserver | undefined;
  let last: DOMRect | null = null;
  let wasChecked = false;
  const [overflowing, setOverflowing] = createSignal(false);

  const pill = () =>
    control?.querySelector<HTMLElement>('[data-slot="segmented-control-indicator"]') ?? null;

  const settle = () => {
    requestAnimationFrame(() => {
      const element = pill();
      const after = element?.getBoundingClientRect();

      if (element === null || after === undefined || after.width === 0) return;

      if (last !== null && last.width > 0) {
        flipFrom(element, last, after, motionTokens.enter);
      }

      last = after;
      control?.querySelector<HTMLElement>("[data-checked]")?.scrollIntoView({
        inline: "nearest",
        block: "nearest",
        behavior: scrollBehavior(),
      });
    });
  };

  /** Keeps the edge fade honest: it only shows while there is more to scroll. */
  const measure = () => {
    if (control === undefined) return;

    setOverflowing(segmentedOverflows(control.scrollWidth, control.clientWidth));
  };

  onSettled(() => {
    settle();
    measure();

    if (control === undefined || typeof ResizeObserver === "undefined") return;

    observer = new ResizeObserver(measure);
    observer.observe(control);
  });

  onCleanup(() => observer?.disconnect());

  createEffect(
    () => props.value,
    () => settle(),
  );

  return (
    <SegmentedControl
      ref={(element: HTMLDivElement) => (control = element)}
      aria-label="Time range"
      value={props.value}
      onValueChange={(next) => {
        if (next === null) return;
        if (next === "custom") props.onCustomPress();
        else props.onPreset(next);
      }}
      data-overflow={overflowing() ? "true" : undefined}
      class="min-w-0 max-md:w-full max-md:[&>[data-slot=segmented-control-item]]:flex-1"
    >
      <SegmentedControlIndicator />
      <For each={overviewPresetRanges}>
        {(option) => (
          <SegmentedControlItem value={option.value}>{option.label}</SegmentedControlItem>
        )}
      </For>
      <SegmentedControlItem
        value="custom"
        onPointerDown={() => (wasChecked = props.value === "custom")}
        onClick={() => {
          if (wasChecked) props.onCustomPress();
          wasChecked = false;
        }}
        onKeyDown={(event: KeyboardEvent) => {
          if (props.value !== "custom") return;
          if (event.key !== "Enter" && event.key !== " ") return;
          event.preventDefault();
          props.onCustomPress();
        }}
        class="inline-flex items-center gap-1.5"
      >
        <CalendarGlyph class="size-3.5" />
        <span>Custom</span>
      </SegmentedControlItem>
    </SegmentedControl>
  );
}