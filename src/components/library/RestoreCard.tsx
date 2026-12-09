import { createSignal, Show } from "solid-js";

import type { Config, ServiceId, SessionIdentity } from "~/api";
import type { UploadResult } from "~/api/backups";
import type { JobRecord } from "~/api/jobs";
import { api, apiFailureMessage } from "~/client/api";
import { uploadArchive } from "~/client/transfer";
import {
  canReceiveLibrary,
  formatBytes,
  restoreItems,
  restoreItemsEmpty,
  restoreSkipped,
  summariseCounts,
  writeSummary,
} from "~/lib/library";
import { Alert } from "~/ui/Alert";
import { Button } from "~/ui/Button";
import { Dialog, DialogContent } from "~/ui/Dialog";
import { toast } from "~/ui/Toast";
import { serviceLabel } from "~/ui/services";

import { ServicePicker } from "./ServicePicker";

const UploadIcon = () => (
  <svg
    class="size-4"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    stroke-width="2"
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
  >
    <path d="M12 16V4" />
    <path d="m7 9 5-5 5 5" />
    <path d="M4 16v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2" />
  </svg>
);

/**
 * Restoring a Spotistats archive (T21 upload, T20 transfer).
 *
 * The upload happens first and is validated by the worker, so the dialog can
 * show what the archive holds and what the chosen target can actually take
 * before a job exists. A category the target cannot write is named up front
 * rather than silently dropped by the workflow.
 */
export function RestoreCard(props: {
  identities: readonly SessionIdentity[];
  config: Config;
  onStarted: (job: JobRecord) => void;
}) {
  const [upload, setUpload] = createSignal<UploadResult | null>(null);
  const [selected, setSelected] = createSignal<ServiceId | null>(null);
  const [uploading, setUploading] = createSignal(false);
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);

  let input: HTMLInputElement | undefined;

  const targets = () =>
    props.identities.filter(
      (identity) =>
        identity.status !== "revoked" &&
        props.config.services[identity.service].enabled &&
        canReceiveLibrary(props.config.services[identity.service].capabilities),
    );

  const chosen = () => {
    const options = targets();

    if (options.length === 0) return null;

    const current = selected();

    return options.some((identity) => identity.service === current)
      ? current
      : (options[0]?.service ?? null);
  };

  const capabilities = () => {
    const service = chosen();

    return service === null
      ? null
      : props.config.services[service].capabilities;
  };

  const serviceName = () => {
    const service = chosen();

    return service === null ? "That service" : serviceLabel(service);
  };

  const items = () => {
    const archive = upload();
    const caps = capabilities();

    return archive === null || caps === null
      ? null
      : restoreItems(caps, archive.counts);
  };

  const nothingToWrite = () => {
    const selection = items();

    return selection !== null && restoreItemsEmpty(selection);
  };

  const skipped = () => {
    const archive = upload();
    const caps = capabilities();

    return archive === null || caps === null
      ? []
      : restoreSkipped(caps, archive.counts);
  };

  const uploadFile = async (file: File) => {
    setUploading(true);
    setError(null);

    const outcome = await uploadArchive(file);

    setUploading(false);

    if (!outcome.ok) {
      setError(outcome.message);
      return;
    }

    setSelected(null);
    setUpload(outcome.upload);
  };

  const close = () => {
    setUpload(null);
    setError(null);
  };

  const start = async () => {
    const archive = upload();
    const service = chosen();
    const selection = items();

    if (archive === null || service === null || selection === null) return;

    setBusy(true);
    setError(null);

    try {
      const job = await api.restore({
        source: { type: "archive", uploadId: archive.uploadId },
        target: service,
        items: selection,
        autoAccept: true,
      });

      props.onStarted(job);
      close();
      toast("Restore started", {
        description: `Restoring your archive to ${serviceLabel(service)}. Follow progress in Recent jobs.`,
      });
    } catch (cause) {
      setError(apiFailureMessage(cause));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section class="flex min-w-0 flex-col rounded-tile bg-surface p-pad">
      <h2 class="text-card-title font-semibold text-ink">Restore</h2>
      <p class="mt-2 flex-1 text-body text-mute">
        Upload a Spotistats archive and restore it to a connected service.
      </p>

      <input
        ref={input}
        type="file"
        accept=".json,.gz,.json.gz,application/json,application/gzip"
        class="hidden"
        aria-hidden="true"
        tabindex="-1"
        onChange={(event) => {
          const file = event.currentTarget.files?.[0];

          event.currentTarget.value = "";

          if (file !== undefined) void uploadFile(file);
        }}
      />

      <Button
        variant="secondary"
        class="mt-4 w-full"
        loading={uploading()}
        onClick={() => input?.click()}
      >
        <UploadIcon />
        Upload a file
      </Button>

      <Show when={error()}>
        {(message) => (
          <Alert tone="danger" class="mt-3">
            {message()}
          </Alert>
        )}
      </Show>

      <Dialog
        open={upload() !== null}
        onOpenChange={(next) => {
          if (!next && !busy()) close();
        }}
      >
        <DialogContent
          title="Restore an archive"
          description="Pick the service to restore into. Close matches are added automatically, and tracks we can't find are skipped."
          footer={
            <>
              <Button onClick={close}>Cancel</Button>
              <Button
                variant="primary"
                loading={busy()}
                disabled={chosen() === null || items() === null || nothingToWrite()}
                onClick={() => void start()}
              >
                Start restore
              </Button>
            </>
          }
        >
          <Show when={upload()}>
            {(archive) => (
              <div class="space-y-5">
                <div class="rounded-control bg-paper p-3">
                  <p class="truncate text-body font-medium text-ink">
                    {archive().filename}
                  </p>
                  <p class="mt-0.5 text-small text-mute">
                    {serviceLabel(archive().source.service)} archive from{" "}
                    {archive().createdAt.slice(0, 10)} ·{" "}
                    {formatBytes(archive().bytes)}
                  </p>
                  <p class="mt-1 text-small text-ink">
                    {summariseCounts(archive().counts)}
                  </p>
                </div>

                <Show
                  when={targets().length > 0}
                  fallback={
                    <p class="text-body text-mute">
                      Connect a service that can receive a library first.
                    </p>
                  }
                >
                  <ServicePicker
                    legend="Service to restore into"
                    name="restore-target"
                    options={targets().map((identity) => ({
                      service: identity.service,
                      detail: writeSummary(
                        props.config.services[identity.service].capabilities,
                      ),
                    }))}
                    value={chosen()}
                    onChange={(service) => {
                      setSelected(service);
                      setError(null);
                    }}
                  />
                </Show>

                <Show when={skipped().length > 0}>
                  <p class="text-small text-mute">
                    {serviceName()} can’t take {skipped().join(", ")}; those
                    stay in the archive.
                  </p>
                </Show>

                <Show when={chosen() !== null && nothingToWrite()}>
                  <Alert tone="warn">
                    Nothing in this archive can be written to that service.
                    Choose another target.
                  </Alert>
                </Show>

                <Show when={error()}>
                  {(message) => <Alert tone="danger">{message()}</Alert>}
                </Show>
              </div>
            )}
          </Show>
        </DialogContent>
      </Dialog>
    </section>
  );
}