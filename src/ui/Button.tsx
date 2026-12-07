import { Button as SdkButton } from "@ui-sdk/solid/button";

export type ButtonVariant = "outline" | "solid" | "primary" | "ghost" | "danger";

/** The classes that give a button or a link the app's button look. */
export function buttonClass(
  variant: ButtonVariant = "outline",
  extra?: string,
): string {
  return ["btn", variant === "outline" ? "" : `btn-${variant}`, extra]
    .filter(Boolean)
    .join(" ");
}

type SdkButtonProps = Parameters<typeof SdkButton>[0];

export type ButtonProps = Omit<SdkButtonProps, "class"> & {
  variant?: ButtonVariant;
  class?: string;
};

export function Button(props: ButtonProps) {
  return (
    <SdkButton
      {...props}
      class={buttonClass(props.variant, props.class)}
    />
  );
}
