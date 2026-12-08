import {
  SegmentedControl,
  SegmentedControlIndicator,
  SegmentedControlItem,
} from "@ui-sdk/solid/segmented-control";
import { For } from "solid-js";

import { flipFrom } from "~/lib/motion";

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

  const pill = () =>
    control?.querySelector<HTMLElement>('[data-slot="segmented-control-indicator"]') ??
    null;

  const choose = (value: T | null) => {
    if (value === null || value === props.value) return;

    // Measured before the control moves the pill, so the flip describes the
    // distance it has to travel rather than snapping into place.
    const before = pill()?.getBoundingClientRect() ?? null;

    props.onValueChange?.(value);

    if (before === null || before.width === 0) return;

    // ui-sdk repositions the pill in the same update; the next frame has the
    // final box to measure against.
    requestAnimationFrame(() => {
      const element = pill();
      const after = element?.getBoundingClientRect();

      if (element === null || after === undefined || after.width === 0) return;

      flipFrom(element, before, after);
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
