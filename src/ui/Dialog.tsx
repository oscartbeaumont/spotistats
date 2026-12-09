import {
  Dialog as SdkDialog,
  DialogBackdrop as SdkDialogBackdrop,
  DialogClose as SdkDialogClose,
  DialogContent as SdkDialogContent,
  DialogDescription as SdkDialogDescription,
  DialogTitle as SdkDialogTitle,
  DialogTrigger as SdkDialogTrigger,
} from "@ui-sdk/solid/dialog";
import { omit, Show } from "solid-js";
import type { JSX } from "@solidjs/web";

import { buttonStyles, type ButtonSize, type ButtonVariant } from "./Button";

export const Dialog = SdkDialog;

export function DialogBackdrop() {
  return <SdkDialogBackdrop class="backdrop-blur-[1px]" />;
}

type TriggerProps = Parameters<typeof SdkDialogTrigger>[0];

export function DialogTrigger(
  props: Omit<TriggerProps, "class"> & {
    class?: string;
    variant?: ButtonVariant;
    size?: ButtonSize;
  },
) {
  const rest = omit(props, "class", "variant", "size");

  return (
    <SdkDialogTrigger
      {...rest}
      class={buttonStyles(
        props.variant ?? "secondary",
        props.size ?? "md",
        props.class,
      )}
    />
  );
}

type CloseProps = Parameters<typeof SdkDialogClose>[0];

export function DialogClose(props: Omit<CloseProps, "class"> & { class?: string }) {
  return <SdkDialogClose {...props} class={buttonStyles("secondary", "md", props.class)} />;
}

/**
 * The panel, its backdrop and its title in one part, so a page writes
 * `<Dialog><DialogTrigger/><DialogContent title="…">…</DialogContent></Dialog>`.
 */
type ContentProps = Parameters<typeof SdkDialogContent>[0];

export function DialogContent(props: {
  title: string;
  description?: string;
  footer?: JSX.Element;
  class?: string;
  /** Where focus lands when the dialog opens, such as a confirmation field. */
  initialFocus?: ContentProps["initialFocus"];
  children: JSX.Element;
}) {
  return (
    <>
      <DialogBackdrop />
      <SdkDialogContent class={props.class} initialFocus={props.initialFocus}>
        <div class="flex items-start justify-between gap-4">
          <div class="min-w-0">
            <SdkDialogTitle>{props.title}</SdkDialogTitle>
            <Show when={props.description}>
              {(description) => (
                <SdkDialogDescription class="mt-2">
                  {description()}
                </SdkDialogDescription>
              )}
            </Show>
          </div>
          <SdkDialogClose
            aria-label="Close"
            class="touch-target -mr-2 -mt-2 inline-flex size-10 shrink-0 items-center justify-center rounded-control border-0 bg-transparent p-0 text-mute hover:bg-prev hover:text-ink"
          >
            <svg
              class="size-4"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
              stroke-linecap="round"
              aria-hidden="true"
            >
              <path d="M18 6 6 18" />
              <path d="m6 6 12 12" />
            </svg>
          </SdkDialogClose>
        </div>
        <div class="mt-4">{props.children}</div>
        <Show when={props.footer}>
          <div class="mt-6 flex flex-wrap justify-end gap-2">{props.footer}</div>
        </Show>
      </SdkDialogContent>
    </>
  );
}
