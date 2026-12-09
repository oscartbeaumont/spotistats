import { createSignal, Show } from "solid-js";

import type { SessionIdentity } from "~/api";
import type { JobRecord } from "~/api/jobs";
import { api, apiFailureMessage } from "~/client/api";
import { isActiveJob, jobDetail, latestBackfill } from "~/lib/library";
import { Alert } from "~/ui/Alert";
import { Button } from "~/ui/Button";
import { ProgressBar } from "~/ui/ProgressBar";
import { toast } from "~/ui/Toast";

import { HistoryRow } from "./HistoryRow";

/**
 * The Last.fm backfill, when Last.fm is connected (T14's workflow, T31's
 * entry point). Last.fm is the one service that can hand over history from
 * before the account existed, so it gets its own row beside the import entry
 * rather than a place in the import dialog: it has no file and no mapping.
 */
export function LastfmRow(props: {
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
        description: "We read your scrobbles oldest first. Follow progress in Recent activity.",
      });
    } catch (cause) {
      setError(apiFailureMessage(cause));
    } finally {
      setBusy(false);
    }
  };

  const description = () => {
    const job = backfill();
    const name = identity()?.displayName ?? identity()?.externalUserId ?? "";
    const who = `Connected as @${name}.`;

    if (job === null) {
      return `${who} Bring in scrobbles from before you joined, no file needed.`;
    }

    const detail = jobDetail(job);

    if (isActiveJob(job.status)) {
      return `Reading your scrobbles, oldest first${detail === null ? "" : ` · ${detail}`}.`;
    }

    if (job.status === "failed") {
      return "The last backfill stopped. Try again to pick up where it left off.";
    }

    return detail === null
      ? `${who} Your scrobbles are in your history.`
      : `${who} ${detail} to your history.`;
  };

  return (
    <Show when={identity()}>
      <HistoryRow
        title="Last.fm backfill"
        description={description()}
        action={
          <Button
            variant="secondary"
            loading={busy()}
            disabled={active()}
            onClick={() => void start()}
          >
            {actionLabel()}
          </Button>
        }
      >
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
      </HistoryRow>
    </Show>
  );
}
