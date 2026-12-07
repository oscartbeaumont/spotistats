import { Progress, ProgressIndicator, ProgressTrack } from "@ui-sdk/solid/progress";
import { For, onSettled, Show } from "solid-js";

import {
  activeExportCount,
  clearFinishedExports,
  exportJobs,
  restoreInterruptedExports,
  type ExportJob,
} from "~/client/exportStore";
import { Button } from "~/ui/Button";

const label = (job: ExportJob) => {
  if (job.status === "queued") return "Queued";
  if (job.status === "running") return `${Math.round(job.progress * 100)}%`;
  if (job.status === "done") return "Done";

  return job.error ?? "Failed";
};

/** Background playlist exports, kept visible across navigation. */
export function ExportProgress() {
  onSettled(() => restoreInterruptedExports());

  return (
    <Show when={exportJobs().length > 0}>
      <aside
        aria-label="Playlist exports"
        class="card shadow-hard fixed bottom-4 right-4 z-50 w-72 max-w-[calc(100vw-2rem)] p-3"
      >
        <div class="mb-3 flex items-center justify-between gap-2">
          <span class="eyebrow">
            {activeExportCount() > 0
              ? `Exporting (${activeExportCount()})`
              : "Exports"}
          </span>
          <Button variant="ghost" class="btn-sm" onClick={clearFinishedExports}>
            Clear
          </Button>
        </div>
        <div class="max-h-64 space-y-3 overflow-y-auto">
          <For each={exportJobs()}>
            {(job) => (
              <div>
                <p class="truncate text-[0.65rem] font-bold uppercase tracking-wide">
                  {job.name}
                </p>
                <Progress
                  aria-label={`${job.name}: ${label(job)}`}
                  class={`mt-1 ${job.status === "error" ? "progress-error" : ""}`}
                  value={Math.round(job.progress * 100)}
                >
                  <ProgressTrack>
                    <ProgressIndicator />
                  </ProgressTrack>
                </Progress>
                <p class="meta mt-1 text-[0.55rem]">{label(job)}</p>
              </div>
            )}
          </For>
        </div>
      </aside>
    </Show>
  );
}
