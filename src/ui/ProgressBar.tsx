import {
  Progress,
  ProgressIndicator,
  ProgressTrack,
} from "@ui-sdk/solid/progress";

/** A determinate progress bar; `value: null` sweeps while the total is unknown. */
export function ProgressBar(props: {
  value: number | null;
  /** Names the bar for screen readers when nothing visible labels it. */
  label: string;
  tone?: "ink" | "cobalt" | "light";
  class?: string;
}) {
  const percent = () =>
    props.value === null ? null : Math.min(100, Math.max(0, props.value));

  return (
    <Progress
      value={percent() ?? undefined}
      aria-label={props.label}
      class={`block w-full ${props.class ?? ""}`}
    >
      <ProgressTrack class={props.tone === "light" ? "bg-white/20" : undefined}>
        <ProgressIndicator
          class={
            props.tone === "cobalt"
              ? "bg-cobalt"
              : props.tone === "light"
                ? "bg-white"
                : "bg-ink"
          }
        />
      </ProgressTrack>
    </Progress>
  );
}
