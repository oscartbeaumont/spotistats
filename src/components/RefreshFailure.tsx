import { buttonStyles } from "~/ui/Button";

/**
 * A failed range change while earlier numbers are still on screen. The page
 * keeps what it had and offers the retry, instead of replacing a usable page
 * with an error just because one request lost.
 */
export function RefreshFailure(props: {
  message: string;
  onRetry: () => void;
  /** The retry is in flight: the button stays put but cannot be pressed again. */
  retrying?: boolean;
  class?: string;
}) {
  return (
    <div
      role="status"
      class={`flex flex-wrap items-center justify-between gap-3 rounded-control border border-line bg-butter px-3 py-2 text-small text-ink ${props.class ?? ""}`}
    >
      <p>
        <span class="font-semibold">Couldn't refresh.</span> {props.message} Showing
        the last numbers that loaded.
      </p>
      <button
        type="button"
        onClick={props.onRetry}
        disabled={props.retrying === true}
        aria-busy={props.retrying === true ? "true" : undefined}
        class={`${buttonStyles("secondary", "sm")} disabled:opacity-60`}
      >
        {props.retrying === true ? "Retrying…" : "Retry"}
      </button>
    </div>
  );
}
