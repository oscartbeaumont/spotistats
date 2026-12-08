import {
  Toast,
  ToastAction,
  ToastClose,
  ToastDescription,
  ToastRegion,
  ToastTitle,
  toast,
} from "@ui-sdk/solid/toast";

export { toast };

const actionClass =
  "inline-flex h-8 items-center rounded-control bg-ink px-3 font-sans text-small font-semibold text-white hover:bg-ink/90";

/**
 * The one toast region. It sits above the mobile tab bar and moves to the
 * top-right on desktop through CSS, so there is still a single region.
 */
export function Toaster() {
  return (
    <ToastRegion
      side="bottom"
      align="end"
      shortcut="alt+t"
      aria-label="Notifications"
      aria-live="polite"
    >
      {() => (
        <Toast>
          <div class="min-w-0 flex-1">
            <ToastTitle class="font-sans text-small font-semibold" />
            <ToastDescription class="mt-0.5 font-sans text-small text-mute" />
          </div>
          <ToastAction class={actionClass} />
          <ToastClose
            aria-label="Dismiss"
            class="touch-target inline-flex size-8 shrink-0 items-center justify-center rounded-control text-mute hover:bg-prev hover:text-ink"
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
          </ToastClose>
        </Toast>
      )}
    </ToastRegion>
  );
}
