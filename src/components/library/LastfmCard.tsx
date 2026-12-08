import { createSignal, Show } from "solid-js";

import type { SessionIdentity } from "~/api";
import type { JobRecord } from "~/api/jobs";
import { api, apiFailureMessage } from "~/client/api";
import { isActiveJob, jobDetail, latestBackfill } from "~/lib/library";
import { Alert } from "~/ui/Alert";
import { Button } from "~/ui/Button";
import { ProgressBar } from "~/ui/ProgressBar";
import { toast } from "~/ui/Toast";

/**
 * The Last.fm backfill, when Last.fm is connected (T14's workflow, T31's
 * entry point). Last.fm is the one service that can hand over history from
 * before the account existed, so it gets its own card rather than an entry in
 * the import list: it has no file and no column mapping.
 */
export function LastfmCard(props: {
  identities: readonly SessionIdentity[];
  jobs: () => readonly JobRecord[];
  onStarted: (job: JobRecord) => void;
}) {
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);

  const identity = () =>
    props.identities.find(
      (candidate) =>
        candidate.service === "lastfm" && candidate.status !== "revoked",
    ) ?? null;

  const backfill = () => {
    const connection = identity();

    return connection === null
      ? null
      : latestBackfill(props.jobs(), connection.id);
  };

  const active = () => {
    const job = backfill();

    return job !== null && isActiveJob(job.status);
  };

  const actionLabel = () => {
    const job = backfill();

    if (job === null) return "Backfill history";
    if (isActiveJob(job.status)) return "Backfill running";
    if (job.status === "succeeded") return "Backfill again";

    return "Try again";
  };

  const percent = () => {
    const progress = backfill()?.progress?.progress ?? null;

    if (progress === null || !(progress.total > 0)) return null;

    return (progress.done / progress.total) * 100;
  };

  const start = async () => {
    const connection = identity();

    if (connection === null) return;

    setBusy(true);
    setError(null);

    try {
      const job = await api.lastfmBackfill(connection.id);

      props.onStarted(job);
      toast("Last.fm backfill started", {
        description: "The pages are read oldest first and appear in Recent jobs.",
      });
    } catch (cause) {
      setError(apiFailureMessage(cause));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Show when={identity()}>
      {(connection) => (
        <section class="min-w-0 rounded-tile bg-surface p-pad">
          <h2 class="text-card-title font-semibold text-ink">
            Last.fm backfill
          </h2>

          <p class="mt-3 flex items-center gap-2 text-body text-ink">
            <span
              aria-hidden="true"
              class="size-2 shrink-0 rounded-pill bg-up"
            />
            <span class="min-w-0 truncate">
              Connected as @
              {connection().displayName ?? connection().externalUserId}
            </span>
          </p>

          <Show
            when={backfill()}
            fallback={
              <p class="mt-2 text-body text-mute">
                Last.fm has the scrobbles from before you joined. Add them to
                your history without a file.
              </p>
            }
          >
            {(job) => (
              <p class="mt-2 text-body text-mute">
                <Show
                  when={job().status === "succeeded"}
                  fallback={
                    <Show
                      when={job().status === "failed"}
                      fallback={
                        <>
                          Reading your scrobbles, oldest first
                          <Show when={jobDetail(job())}>
                            {" · "}
                            {jobDetail(job())}
                          </Show>
                        </>
                      }
                    >
                      The last backfill stopped. Try again; it resumes where it
                      left off.
                    </Show>
                  }
                >
                  <Show
                    when={jobDetail(job())}
                    fallback="Your scrobbles are in your history."
                  >
                    {(detail) => <>{detail()} to your history.</>}
                  </Show>
                </Show>
              </p>
            )}
          </Show>

          <Show when={active()}>
            <ProgressBar
              value={percent()}
              tone="cobalt"
              label="Last.fm backfill progress"
              class="mt-3"
            />
          </Show>

          <Show when={error()}>
            {(message) => (
              <Alert tone="danger" class="mt-3">
                {message()}
              </Alert>
            )}
          </Show>

          <Button
            variant="secondary"
            class="mt-4 w-full"
            loading={busy()}
            disabled={active()}
            onClick={() => void start()}
          >
            {actionLabel()}
          </Button>
        </section>
      )}
    </Show>
  );
}