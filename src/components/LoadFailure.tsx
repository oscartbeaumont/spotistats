import { createSignal, Show } from "solid-js";
import type { JSX } from "@solidjs/web";

import { Button } from "~/ui/Button";

/** Why the page's data is missing, with the one action that helps. */
export function LoadFailure(props: {
  /** The page's own wording; the stats heading is the default. */
  title?: string;
  message: string;
  rateLimited?: boolean;
  /** May be async: the button spins and blocks a second press while it runs. */
  onRetry: () => void | Promise<void>;
  class?: string;
  /** Extra navigation shown beside the retry, such as "Back to library". */
  children?: JSX.Element;
}) {
  const [retrying, setRetrying] = createSignal(false);

  const retry = async () => {
    if (retrying()) return;

    setRetrying(true);

    try {
      await props.onRetry();
    } finally {
      setRetrying(false);
    }
  };

  return (
    <section
      role="alert"
      class={`rounded-tile border border-down/40 bg-down-bg p-pad ${props.class ?? ""}`}
    >
      <h2 class="text-card-title font-semibold text-down">
        {props.title ??
          (props.rateLimited === true
            ? "Too many requests"
            : "We couldn't load your stats")}
      </h2>
      <p class="mt-1.5 max-w-[60ch] text-body text-ink">{props.message}</p>
      <div class="mt-4 flex flex-wrap items-center gap-3">
        <Button
          variant="secondary"
          size="sm"
          loading={retrying()}
          onClick={() => void retry()}
        >
          Try again
        </Button>
        <Show when={props.children}>
          <div class="text-small font-medium text-cobalt">{props.children}</div>
        </Show>
      </div>
    </section>
  );
}
