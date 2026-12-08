import { buttonStyles } from "~/ui/Button";

/** Why the page's data is missing, with the one action that helps. */
export function LoadFailure(props: {
  message: string;
  rateLimited?: boolean;
  onRetry: () => void;
  class?: string;
}) {
  return (
    <section
      role="alert"
      class={`rounded-tile border border-down/40 bg-down-bg p-pad ${props.class ?? ""}`}
    >
      <h2 class="text-card-title font-semibold text-down">
        {props.rateLimited === true ? "Too many requests" : "We couldn't load your stats"}
      </h2>
      <p class="mt-1.5 max-w-[60ch] text-body text-ink">{props.message}</p>
      <button
        type="button"
        onClick={props.onRetry}
        class={`${buttonStyles("secondary", "sm")} mt-4`}
      >
        Try again
      </button>
    </section>
  );
}
