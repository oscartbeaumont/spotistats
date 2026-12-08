import { buttonStyles } from "~/ui/Button";

/**
 * A failed range change while earlier numbers are still on screen. The page
 * keeps what it had and offers the retry, instead of replacing a usable page
 * with an error just because one request lost.
 */
export function RefreshFailure(props: {
  message: string;
  onRetry: () => void;
  class?: string;
}) {
  return (
    <div
      role="status"
      class={`flex flex-wrap items-center justify-between gap-3 rounded-control border border-line bg-butter px-3 py-2 text-small text-ink ${props.class ?? ""}`}
    >
      <p>
        <span class="font-semibold">Couldn't refresh.</span> {props.message} Showing
        the last numbers.
      </p>
      <button
        type="button"
        onClick={props.onRetry}
        class={buttonStyles("secondary", "sm")}
      >
        Retry
      </button>
    </div>
  );
}
