import { Show } from "solid-js";

import { Alert } from "~/ui/Alert";

/** The line shown when a manual stats refresh fails. */
export function RefreshFailure(props: { message: string | null }) {
  return (
    <Show when={props.message}>
      {(message) => (
        <Alert tone="danger" class="mt-3 text-[0.7rem]">
          Refresh failed: {message()}. Try again.
        </Alert>
      )}
    </Show>
  );
}
