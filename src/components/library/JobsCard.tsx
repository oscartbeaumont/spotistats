import { createEffect, createSignal, For, onCleanup, Show } from "solid-js";

import type { JobRecord } from "~/api/jobs";
import { subscribeJob, type JobSubscription } from "~/client/jobs";
import {
  backupDownloadHref,
  isActiveJob,
  jobDetail,
  jobTitle,
} from "~/lib/library";
import { Alert } from "~/ui/Alert";
import { Button } from "~/ui/Button";
import { ProgressBar } from "~/ui/ProgressBar";
import { Skeleton } from "~/ui/Skeleton";

import { StatusChip } from "./StatusChip";

/** How many rows the card shows before it stops being "recent". */
const shown = 6;

/**
 * One job row: its title, its latest counts and, while it runs, a live bar.
 *
 * The row subscribes to the job's hub only while the status can still change.
 * When the job finishes the page reloads the list once, which brings the stored
 * result (counts, download link) with it; the reload also unmounts this row, so
 * the subscription is closed exactly once.
 */
function JobRow(props: {
  job: JobRecord;
  onFinished: () => void;
}) {
  const [subscription, setSubscription] = createSignal<JobSubscription | null>(
    null,
  );
  const [reported, setReported] = createSignal(false);

  const snapshot = () => subscription()?.state.snapshot ?? props.job.progress;
  const active = () => isActiveJob(snapshot()?.status ?? props.job.status);

  const progress = () => {
    const current = snapshot()?.progress;

    if (current === null || current === undefined) return null;
    if (!(current.total > 0)) return null;

    return (current.done / current.total) * 100;
  };

  const download = () => backupDownloadHref(props.job);

  // The hub socket exists only while the job can still change. Creating it in
  // an effect (not during render) keeps server rendering free of sockets and
  // closes it exactly once when the row goes away.
  createEffect(
    () => (isActiveJob(props.job.status) ? props.job.id : ""),
    (id) => {
      if (id === "") return;

      const next = subscribeJob(id);

      setSubscription(next);

      onCleanup(() => {
        next.close();
        setSubscription(null);
      });
    },
  );

  // When the hub says the job is over, reload once so the stored result (and
  // its download link) replaces the live view. The reload replaces this row.
  createEffect(
    () => subscription()?.state.snapshot ?? null,
    (next) => {
      if (next === null || reported()) return;
      if (isActiveJob(next.status)) return;

      setReported(true);
      props.onFinished();
    },
  );

  return (
    <li class="border-b border-line py-4 first:pt-0 last:border-0 last:pb-0">
      <div class="flex items-start justify-between gap-4">
        <div class="min-w-0">
          <a
            href={`/library/jobs/${encodeURIComponent(props.job.id)}`}
            class="no-underline text-body font-semibold text-ink hover:text-cobalt"
          >
            {jobTitle(props.job)}
          </a>
          {/* On a phone the counts sit under the title: there is no room for a
              right-hand column beside the status chip. */}
          <Show when={jobDetail(props.job)}>
            {(detail) => (
              <p class="mt-0.5 text-small text-mute sm:hidden">{detail()}</p>
            )}
          </Show>
          <Show when={download()}>
            {(href) => (
              <a
                href={href()}
                download
                class="-mb-2 mt-0.5 flex min-h-11 w-fit items-center text-small font-semibold text-cobalt no-underline hover:underline"
              >
                Download
              </a>
            )}
          </Show>
        </div>
        <div class="flex shrink-0 items-center gap-2.5">
          <Show when={jobDetail(props.job)}>
            {(detail) => (
              <span class="hidden text-right text-small text-mute sm:inline">
                {detail()}
              </span>
            )}
          </Show>
          <StatusChip status={snapshot()?.status ?? props.job.status} />
        </div>
      </div>

      <Show when={active()}>
        <ProgressBar
          value={progress()}
          tone="cobalt"
          label={`${jobTitle(props.job)} progress`}
          class="mt-3"
        />
      </Show>
    </li>
  );
}
/** The Library's job list: what ran, what is running and what can be downloaded. */
export function JobsCard(props: {
  jobs: () => readonly JobRecord[];
  loading: boolean;
  /** Why the list could not be read; the card owns the retry, not the page. */
  error: string | null;
  onRetry: () => void;
  onFinished: () => void;
}) {
  const visible = () => props.jobs().slice(0, shown);

  return (
    <section class="min-w-0 rounded-tile bg-surface p-pad">
      <header class="flex items-center justify-between gap-4">
        <h2 class="text-card-title font-semibold text-ink">Recent jobs</h2>
      </header>

      <Show when={props.error}>
        {(message) => (
          <Alert tone="danger" class="mt-3">
            <p>{message()}</p>
            <Button
              variant="secondary"
              size="sm"
              class="mt-3"
              onClick={props.onRetry}
            >
              Try again
            </Button>
          </Alert>
        )}
      </Show>

      <Show
        when={!props.loading || props.jobs().length > 0}
        fallback={
          <div class="mt-4 space-y-4">
            <Skeleton class="h-5 w-40" />
            <Skeleton class="h-5 w-56" />
            <Skeleton class="h-5 w-48" />
          </div>
        }
      >
        <Show
          when={visible().length > 0}
          fallback={
            <Show when={props.error === null}>
              <p class="mt-3 text-body text-mute">
                Nothing has run yet. Backups, imports and transfers appear here
                while they work, and stay after you close the tab.
              </p>
            </Show>
          }
        >
          <ul class="mt-3">
            <For each={visible()}>
              {(job) => <JobRow job={job} onFinished={props.onFinished} />}
            </For>
          </ul>
        </Show>
      </Show>
    </section>
  );
}
