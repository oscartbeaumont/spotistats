import { useLocation, useNavigate } from "@solidjs/router";
import { createEffect, onSettled } from "solid-js";

import { refreshUnseenJobs } from "~/client/unseen";
import {
  decodeTransferParams,
  transferTitle,
} from "~/lib/transfer";
import { toast } from "~/ui/Toast";

/**
 * Announces a job that finished while its owner was somewhere else.
 *
 * D1 keeps `result_seen = 0` until the job page is opened, so this reads the
 * job list on arrival, then only when the next page is in the Library where
 * the jobs live. One toast per unseen job per visit, linking straight to it.
 * The shell's Library dot comes from the same store.
 */
export function UnseenJobs() {
  const location = useLocation();
  const navigate = useNavigate();

  // Per visit, not per navigation: a toast closed once stays closed.
  const announced = new Set<string>();
  let started = false;

  const announce = async () => {
    const jobs = await refreshUnseenJobs();

    for (const job of jobs) {
      if (announced.has(job.id)) continue;

      announced.add(job.id);

      const title = transferTitle(decodeTransferParams(job.params));
      const ended =
        job.status === "succeeded"
          ? "finished"
          : job.status === "failed"
            ? "stopped"
            : "was cancelled";

      // The action navigates through the router: the toast's own link press
      // is a button press, and the router owns the page transition.
      toast(`Your transfer ${ended}`, {
        description: `${title} · open it to see what changed.`,
        action: {
          label: "View",
          onAction: () => navigate(`/library/jobs/${job.id}`),
        },
      });
    }
  };

  onSettled(() => {
    started = true;
    void announce();
  });

  createEffect(
    () => location.pathname,
    (path, previous) => {
      // Arriving on the Library is when the badge and a finished job matter;
      // every other navigation would spend a D1 read to learn nothing new.
      if (!started || path === previous) return;
      if (path.startsWith("/library")) void announce();
    },
  );

  return null;
}
