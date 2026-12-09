import {
  Drawer,
  DrawerBackdrop,
  DrawerClose,
  DrawerContent,
  DrawerDescription,
  DrawerTitle,
  DrawerTrigger,
} from "@ui-sdk/solid/drawer";
import { Show } from "solid-js";
import type { JSX } from "@solidjs/web";

import { buttonStyles } from "./Button";

/**
 * A mobile bottom sheet. Escape, a backdrop press and a downward drag all
 * close it; ui-sdk ties the drag and the backdrop opacity together.
 */
export function Sheet(props: {
  trigger: JSX.Element;
  title: string;
  description?: string;
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  triggerClass?: string;
  children: JSX.Element;
}) {
  return (
    <Drawer open={props.open} defaultOpen={props.defaultOpen} onOpenChange={props.onOpenChange}>
      <DrawerTrigger class={buttonStyles("secondary", "md", props.triggerClass)}>
        {props.trigger}
      </DrawerTrigger>
      <DrawerBackdrop />
      <DrawerContent>
        <div class="mx-auto mb-4 h-1 w-9 rounded-pill bg-line" aria-hidden="true" />
        <div class="flex items-start justify-between gap-4">
          <div class="min-w-0">
            <DrawerTitle>{props.title}</DrawerTitle>
            <Show when={props.description}>
              {(description) => <DrawerDescription class="mt-1">{description()}</DrawerDescription>}
            </Show>
          </div>
          <DrawerClose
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
          </DrawerClose>
        </div>
        <div class="mt-4 pb-[var(--safe-bottom)]">{props.children}</div>
      </DrawerContent>
    </Drawer>
  );
}
