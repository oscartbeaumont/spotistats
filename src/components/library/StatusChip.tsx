import type { JSX } from "@solidjs/web";

import type { JobStatus } from "~/api/jobs";
import { jobStatusLabels, jobStatusTone, type JobTone } from "~/lib/library";

/** The pill beside a job row: cobalt while it runs, butter when it waits. */
const tones: Record<JobTone, string> = {
  run: "border border-cobalt/40 text-cobalt",
  review: "border border-butter bg-butter text-ink",
  wait: "border border-butter bg-butter text-ink",
  done: "border border-up/30 bg-up-bg text-up",
  failed: "border border-down/30 bg-down-bg text-down",
  neutral: "border border-line text-mute",
};

export function StatusChip(props: {
  status: JobStatus;
  /** Replaces the status word, for a count such as "3 left". */
  label?: JSX.Element;
}) {
  return (
    <span
      class={`inline-flex shrink-0 items-center rounded-pill px-2.5 py-0.5 text-small font-medium ${tones[jobStatusTone(props.status)]}`}
    >
      {props.label ?? jobStatusLabels[props.status]}
    </span>
  );
}
