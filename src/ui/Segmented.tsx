import {
  SegmentedControl,
  SegmentedControlIndicator,
  SegmentedControlItem,
} from "@ui-sdk/solid/segmented-control";
import { For } from "solid-js";

export interface SegmentedOption<T extends string> {
  readonly value: T;
  readonly label: string;
  readonly disabled?: boolean;
}

/**
 * The design system's range control: the active pill is ink with white text
 * and moves between items. ui-sdk supplies the radio-group keyboard behaviour.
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
  return (
    <SegmentedControl
      aria-label={props.label}
      value={props.value}
      defaultValue={props.defaultValue}
      onValueChange={(value) => {
        if (value !== null) props.onValueChange?.(value);
      }}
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
