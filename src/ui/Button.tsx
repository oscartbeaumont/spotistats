import { Button as SdkButton } from "@ui-sdk/solid/button";

export type ButtonVariant =
  | "primary"
  | "secondary"
  | "ghost"
  | "danger"
  | "inverse"
  | "inverse-outline";
export type ButtonSize = "sm" | "md" | "lg";

/** The old brutalist variants still passed by the pages T26 to T36 replace. */
export type LegacyButtonVariant = "outline" | "solid";

/** The design system's button classes, for an anchor that has to look like one. */
export function buttonStyles(
  variant: ButtonVariant = "secondary",
  size: ButtonSize = "md",
  extra?: string,
): string {
  return [buttonClasses(variant, size), extra].filter(Boolean).join(" ");
}

const tones: Record<ButtonVariant, string> = {
  primary:
    "border border-cobalt bg-cobalt text-white hover:bg-cobalt/90 disabled:hover:bg-cobalt",
  secondary:
    "border border-line bg-surface text-ink hover:border-mute/40 hover:bg-prev/50 disabled:hover:border-line disabled:hover:bg-surface",
  ghost:
    "border border-transparent bg-transparent text-ink hover:bg-prev/60 disabled:hover:bg-transparent",
  danger:
    "border border-down bg-down text-white hover:bg-down/90 disabled:hover:bg-down",
  // On a cobalt tile the primary action is the page's white surface, so the
  // pair stays the palette's white-on-cobalt and ink-on-white.
  inverse:
    "border border-white bg-white text-ink hover:bg-white/90 disabled:hover:bg-white",
  "inverse-outline":
    "border border-white/60 bg-transparent text-white hover:border-white disabled:hover:border-white/60",
};

/* `min-h` rather than a fixed height: a button has to grow with the
   reader's text size instead of clipping its label. */
const sizes: Record<ButtonSize, string> = {
  sm: "min-h-9 gap-1.5 rounded-control px-3 text-small",
  md: "min-h-11 gap-2 rounded-control px-4 text-body",
  lg: "min-h-12 gap-2 rounded-control px-6 text-body",
};

function buttonClasses(variant: ButtonVariant, size: ButtonSize): string {
  return [
    // `whitespace-normal` in place of ui-sdk's nowrap: a label that no
    // longer fits its column (a long action at 200% text) wraps onto a second
    // line instead of pushing the button — and the page — past the viewport.
    "ui-button press no-underline inline-flex select-none items-center justify-center whitespace-normal text-center font-sans font-semibold",
    // The colour and scale transitions live in motion.css's .ui-button rule:
    // an unlayered transition there is the only way to keep both the colours
    // and the press's scale on one property list. The disabled/aria-disabled
    // pair also has an unlayered counterpart there, because these utilities
    // are layered and would lose to those rules.
    "disabled:pointer-events-none disabled:transition-none disabled:active:scale-100 disabled:cursor-not-allowed disabled:opacity-45",
    "aria-disabled:pointer-events-none aria-disabled:transition-none aria-disabled:active:scale-100 aria-disabled:cursor-not-allowed",
    tones[variant],
    sizes[size],
  ].join(" ");
}

type SdkButtonProps = Parameters<typeof SdkButton>[0];

export type ButtonProps = Omit<SdkButtonProps, "class" | "variant"> & {
  variant?: ButtonVariant | LegacyButtonVariant;
  size?: ButtonSize;
  /** Shows a spinner and blocks presses while an action runs. */
  loading?: boolean;
  class?: string;
};

const modernVariant = (variant: ButtonProps["variant"]): ButtonVariant => {
  if (variant === "outline") return "secondary";
  if (variant === "solid") return "primary";

  return variant ?? "secondary";
};

export function Button(props: ButtonProps) {
  const busy = () => props.loading === true;

  return (
    <SdkButton
      {...props}
      class={buttonStyles(modernVariant(props.variant), props.size, props.class)}
      disabled={props.disabled || busy()}
      focusableWhenDisabled={busy() || props.focusableWhenDisabled}
      aria-busy={busy() ? "true" : undefined}
    >
      {props.children}
      {busy() && (
        <svg
          class="size-4 animate-spin motion-reduce:animate-none"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="2.5"
          stroke-linecap="round"
          aria-hidden="true"
        >
          <path d="M21 12a9 9 0 1 1-6.219-8.56" />
        </svg>
      )}
    </SdkButton>
  );
}
