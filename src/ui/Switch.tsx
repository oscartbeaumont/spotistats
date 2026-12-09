import { Field, FieldDescription, FieldLabel } from "@ui-sdk/solid/field";
import { Switch as SdkSwitch, SwitchThumb } from "@ui-sdk/solid/switch";
import { Show } from "solid-js";

/** A labelled setting that takes effect as soon as it changes. */
export function Switch(props: {
  label: string;
  description?: string;
  checked?: boolean;
  defaultChecked?: boolean;
  onCheckedChange?: (checked: boolean) => void;
  disabled?: boolean;
  name?: string;
  class?: string;
}) {
  return (
    <Field
      class={`flex flex-row items-start justify-between gap-4 ${props.class ?? ""}`}
    >
      <div class="min-w-0">
        <FieldLabel>{props.label}</FieldLabel>
        <Show when={props.description}>
          {(description) => <FieldDescription>{description()}</FieldDescription>}
        </Show>
      </div>
      <SdkSwitch
        checked={props.checked}
        defaultChecked={props.defaultChecked}
        onCheckedChange={props.onCheckedChange}
        disabled={props.disabled}
        name={props.name}
      >
        <SwitchThumb />
      </SdkSwitch>
    </Field>
  );
}
