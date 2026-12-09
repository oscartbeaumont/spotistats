import { Show } from "solid-js";

/**
 * Week mode's navigator. It sits beside the range control on desktop and on
 * its own row on a phone, where the segmented control takes the full width.
 */
export function WeekNavigator(props: {
  label: string;
  isPartial?: boolean;
  onOlder?: (() => void) | undefined;
  onNewer?: (() => void) | undefined;
  class?: string;
}) {
  const button = "touch-target inline-flex size-8 items-center justify-center rounded-control border border-line bg-surface text-ink transition-colors duration-[var(--dur-hover)] hover:bg-prev disabled:cursor-not-allowed disabled:opacity-40";

  return (
    <div class={`flex items-center gap-2 ${props.class ?? ""}`}>
      <button
        type="button"
        aria-label="Previous week"
        class={button}
        disabled={props.onOlder === undefined}
        onClick={() => props.onOlder?.()}
      >
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="size-4" aria-hidden="true">
          <path d="m15 18-6-6 6-6" />
        </svg>
      </button>
      <span class="min-w-[10.5rem] text-center font-mono text-[0.6875rem] text-mute">
        {props.label}
        <Show when={props.isPartial}>
          <span class="text-mute"> · so far</span>
        </Show>
      </span>
      <button
        type="button"
        aria-label="Next week"
        class={button}
        disabled={props.onNewer === undefined}
        onClick={() => props.onNewer?.()}
      >
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="size-4" aria-hidden="true">
          <path d="m9 18 6-6-6-6" />
        </svg>
      </button>
    </div>
  );
}
