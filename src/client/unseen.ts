import { createSignal } from "solid-js";

import type { JobRecord } from "~/api/jobs";
import { finishedUnseen } from "~/lib/unseen";
import { transferApi } from "./transfer";

/**
 * The finished-jobs badge, shared by the app chrome and the toast.
 *
 * One module-level signal: the shell renders a dot for the count and the
 * watcher announces each job once per visit. A failed list leaves the last
 * answer alone, because the badge is a hint and the job page is the truth.
 */

const [unseen, setUnseen] = createSignal<readonly JobRecord[]>([]);

/** Finished jobs nobody has looked at yet, newest first. */
export const unseenJobs = unseen;

export const unseenCount = (): number => unseen().length;

/**
 * How many recent jobs the badge reads. Unseen results are recent by nature,
 * and the full list is the Library page's job, not every navigation's.
 */
export const unseenJobLimit = 10;

/** Reads the account's recent jobs and keeps the unseen finished ones. */
export async function refreshUnseenJobs(): Promise<readonly JobRecord[]> {
  try {
    const answer = await transferApi.jobs(unseenJobLimit);
    const jobs = finishedUnseen(answer.jobs);

    setUnseen(jobs);

    return jobs;
  } catch {
    // The badge keeps its last answer; the next visit tries again.
    return unseen();
  }
}

/** Drops a job after its page marked the result seen. */
export function forgetUnseen(id: string): void {
  setUnseen((current) => current.filter((job) => job.id !== id));
}
