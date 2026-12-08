import {
  SegmentedControl,
  SegmentedControlIndicator,
  SegmentedControlItem,
} from "@ui-sdk/solid/segmented-control";
import { For, createSignal, onCleanup, onSettled } from "solid-js";

import { flipFrom, motionTokens, scrollBehavior } from "~/lib/motion";

import { segmentedOverflows } from "./segmentOverflow";

export interface SegmentedOption<T extends string> {
  readonly value: T;
  readonly label: string;
  readonly disabled?: boolean;
}

/**
 * The design system's range control: the active pill is ink with white text
 * and moves between items. ui-sdk supplies the radio-group keyboard behaviour
 * and places the pill; the movement itself is a transform-only FLIP so a range
 * change never animates layout (DESIGN.md → Motion).
 */
export function Segmented<T extends string>(props: {
  options: ReadonlyArray<SegmentedOption<T>>;
  value?: T | null;
  defaultValue?: T | null;
  onValueChange?: (value: T) => void;
  /** Names the group for screen readers when there is no visible label. */
  label: string;
  disabled?: boolean;
  class?: string;
}) {
  let control: HTMLDivElement | undefined;
  let observer: ResizeObserver | undefined;
  const [overflowing, setOverflowing] = createSignal(false);

  const pill = () =>
    control?.querySelector<HTMLElement>('[data-slot="segmented-control-indicator"]') ??
    null;

  /** Keeps the edge fade honest: it only shows while there is more to scroll. */
  const measure = () => {
    if (control === undefined) return;

    setOverflowing(segmentedOverflows(control.scrollWidth, control.clientWidth));
  };

  onSettled(() => {
    measure();

    if (control === undefined || typeof ResizeObserver === "undefined") return;

    observer = new ResizeObserver(measure);
    observer.observe(control);
  });

  onCleanup(() => observer?.disconnect());

  /** Brings a newly chosen item into view without scrolling the page. */
  const revealChecked = () => {
    control
      ?.querySelector<HTMLElement>("[data-checked]")
      ?.scrollIntoView({
        inline: "nearest",
        block: "nearest",
        behavior: scrollBehavior(),
      });
  };

  const choose = (value: T | null) => {
    if (value === null || value === props.value) return;

    // Measured before the control moves the pill, so the flip describes the
    // distance it has to travel rather than snapping into place.
    const before = pill()?.getBoundingClientRect() ?? null;

    props.onValueChange?.(value);

    // ui-sdk repositions the pill and the checked item in the same update;
    // the next frame has the final boxes to measure and scroll against.
    requestAnimationFrame(() => {
      revealChecked();

      if (before === null || before.width === 0) return;

      const element = pill();
      const after = element?.getBoundingClientRect();

      if (element === null || after === undefined || after.width === 0) return;

      flipFrom(element, before, after, motionTokens.enter);
    });
  };

  return (
    <SegmentedControl
      ref={(element: HTMLDivElement) => (control = element)}
      aria-label={props.label}
      value={props.value}
      defaultValue={props.defaultValue}
      onValueChange={choose}
      disabled={props.disabled}
      data-overflow={overflowing() ? "true" : undefined}
      class={props.class}
    >
      <SegmentedControlIndicator />
      <For each={props.options}>
        {(option) => (
          <SegmentedControlItem value={option.value} disabled={option.disabled}>
            {option.label}
          </SegmentedControlItem>
        )}
      </For>
    </SegmentedControl>
  );
}
