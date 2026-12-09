import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
} from "@ui-sdk/solid/field";
import { Input } from "@ui-sdk/solid/input";
import { Show } from "solid-js";

/** A labelled text input with an optional description and error message. */
export function TextField(props: {
  label: string;
  name?: string;
  type?: "text" | "email" | "password" | "search" | "url";
  value?: string;
  defaultValue?: string;
  onValueChange?: (value: string) => void;
  placeholder?: string;
  description?: string;
  error?: string;
  required?: boolean;
  disabled?: boolean;
  readOnly?: boolean;
  autocomplete?: string;
  class?: string;
}) {
  return (
    <Field
      name={props.name}
      invalid={props.error === undefined ? undefined : true}
      class={props.class}
    >
      <FieldLabel>{props.label}</FieldLabel>
      <Input
        type={props.type}
        value={props.value}
        defaultValue={props.defaultValue}
        onValueChange={props.onValueChange}
        placeholder={props.placeholder}
        required={props.required}
        disabled={props.disabled}
        readonly={props.readOnly}
        autocomplete={props.autocomplete}
      />
      <Show when={props.description}>
        {(description) => <FieldDescription>{description()}</FieldDescription>}
      </Show>
      <Show when={props.error}>
        {(error) => <FieldError>{error()}</FieldError>}
      </Show>
    </Field>
  );
}
