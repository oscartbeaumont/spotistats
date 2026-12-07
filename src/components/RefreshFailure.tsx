import { Show } from "solid-js";

/**
 * The line shown when a manual stats refresh fails.
 *
 * The request retries a few times before it gives up, and by then the button
 * has returned to normal and the dashboard looks unchanged. Without this the
 * user waits for a sync that was never queued.
 */
export function RefreshFailure(props: { message: string | null }) {
  return (
    <Show when={props.message}>
      {(message) => (
        <p
          role="alert"
          class="mt-3 border-[3px] border-red-800 p-3 text-[0.65rem] font-bold leading-5 text-red-700"
        >
          Refresh failed: {message()}. Try again.
        </p>
      )}
    </Show>
  );
}
