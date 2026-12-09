import {
  Dialog,
  DialogBackdrop,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@ui-sdk/solid/dialog";
import { createEffect, createSignal, Show } from "solid-js";

import { ImportPanel } from "./ImportPanel";

/**
 * The focused import flow, opened from the Library's history list.
 *
 * The panel mounts the first time the dialog opens and then stays mounted
 * (`keepMounted`): a file is parsed in the browser, so unmounting the panel
 * would abort it. Closing the dialog only hides it, and the running import
 * keeps reporting to Recent activity. The shared `~/ui/Dialog` wrapper has no
 * `keepMounted`, so this one composes ui-sdk's parts directly with the same
 * header layout.
 */
export function ImportDialog(props: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onJobsChanged: () => void;
  onRunningChange: (running: boolean) => void;
}) {
  const [opened, setOpened] = createSignal(false);

  // Latch the first open. The effect only writes once, so it never loops.
  createEffect(
    () => props.open,
    (open) => {
      if (open) setOpened(true);
    },
  );

  const ready = () => props.open || opened();

  return (
    <Show when={ready()}>
      <Dialog open={props.open} onOpenChange={props.onOpenChange}>
        <DialogBackdrop class="backdrop-blur-[1px]" />
        <DialogContent
          keepMounted
          class="max-h-[calc(100dvh-2rem)] w-[min(38rem,calc(100vw-2rem))] overflow-y-auto"
        >
          <div class="flex items-start justify-between gap-4">
            <div class="min-w-0">
              <DialogTitle>Import history</DialogTitle>
              <DialogDescription class="mt-2">
                Add plays from an export you already have. Pick where it came
                from.
              </DialogDescription>
            </div>
            <DialogClose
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
            </DialogClose>
          </div>
          <div class="mt-5">
            <ImportPanel
              onJobsChanged={props.onJobsChanged}
              onRunningChange={props.onRunningChange}
            />
          </div>
        </DialogContent>
      </Dialog>
    </Show>
  );
}
