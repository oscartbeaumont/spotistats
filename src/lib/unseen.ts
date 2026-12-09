import type { JobRecord, JobStatus } from "~/api/jobs";

import { isTerminal } from "./jobs";

/**
 * What the Library badge and the "transfer finished" toast have to show.
 *
 * A job is unseen when its result exists and its page was never opened after
 * it finished: D1's `result_seen` is the only record of that, so the client
 * never guesses from timestamps.
 */

/** The statuses that mean "still using a slot" (ARCHITECTURE §7.2). */
export const activeJobStatuses: readonly JobStatus[] = [
  "queued",
  "running",
  "needs_review",
  "writing",
  "waiting_quota",
];

/** Finished jobs whose result has not been looked at yet. */
export function finishedUnseen(jobs: readonly JobRecord[]): readonly JobRecord[] {
  return jobs.filter((job) => isTerminal(job.status) && !job.resultSeen);
}

/** Jobs that hold one of an account's two active slots. */
export function activeJobs(jobs: readonly JobRecord[]): readonly JobRecord[] {
  return jobs.filter((job) => activeJobStatuses.includes(job.status));
}
