import { createEffect, createSignal, For, Show } from "solid-js";

import type { Config, ServiceId, SessionIdentity } from "~/api";
import type { BackupInclude } from "~/api/backups";
import type { JobRecord } from "~/api/jobs";
import { api, apiFailureMessage } from "~/client/api";
import {
  backupCategories,
  defaultBackupInclude,
  serviceSummary,
} from "~/lib/library";
import { Alert } from "~/ui/Alert";
import { Button } from "~/ui/Button";
import { Dialog, DialogContent } from "~/ui/Dialog";
import { toast } from "~/ui/Toast";
import { serviceLabel } from "~/ui/services";

import { ServicePicker } from "./ServicePicker";

/**
 * Choosing a service and what to take from it.
 *
 * The categories come from the service's capabilities, so a service that
 * cannot read saved albums shows the row unchecked and disabled instead of a
 * job that fails after a minute. History is always available: it comes from
 * the account's own store (ARCHITECTURE §7.3).
 */
export function BackupDialog(props: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  identities: readonly SessionIdentity[];
  config: Config;
  onStarted: (job: JobRecord) => void;
}) {
  const [selected, setSelected] = createSignal<ServiceId | null>(null);
  const [include, setInclude] = createSignal<BackupInclude>(
    defaultBackupInclude(null),
  );
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);

  const available = () =>
    props.identities.filter(
      (identity) =>
        identity.status !== "revoked" &&
        props.config.services[identity.service]?.enabled === true,
    );

  const chosen = () => {
    const options = available();

    if (options.length === 0) return null;

    const current = selected();

    return options.some((identity) => identity.service === current)
      ? current
      : (options[0]?.service ?? null);
  };

  const capabilities = () => {
    const service = chosen();

    return service === null ? null : props.config.services[service].capabilities;
  };

  // A new service starts from what it can actually read. This only runs when
  // the selection changes, so unticking one category survives a re-render.
  createEffect(
    () => chosen(),
    (service) => {
      setInclude(
        defaultBackupInclude(
          service === null ? null : props.config.services[service].capabilities,
        ),
      );
    },
  );

  const serviceName = () => {
    const service = chosen();

    return service === null ? "this service" : serviceLabel(service);
  };

  const anyCategory = () => Object.values(include()).some(Boolean);

  const options = () =>
    available().map((identity) => ({
      service: identity.service,
      detail: serviceSummary(props.config.services[identity.service].capabilities),
    }));

  const start = async () => {
    const service = chosen();

    if (service === null) return;

    setBusy(true);
    setError(null);

    try {
      const job = await api.backup({ service, include: include() });

      props.onStarted(job);
      props.onOpenChange(false);
      toast("Backup started", {
        description: `We're saving your ${serviceLabel(service)} library. The download appears in Recent activity and stays available for 24 hours.`,
      });
    } catch (cause) {
      setError(apiFailureMessage(cause));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={props.open}
      onOpenChange={(next) => {
        if (!busy()) props.onOpenChange(next);
      }}
    >
      <DialogContent
        title="Back up a service"
        description="Download a zip of your library and history that you can restore later. The download stays available for 24 hours."
        footer={
          <>
            <Button onClick={() => props.onOpenChange(false)}>Cancel</Button>
            <Button
              variant="primary"
              loading={busy()}
              disabled={chosen() === null || !anyCategory()}
              onClick={() => void start()}
            >
              Start backup
            </Button>
          </>
        }
      >
        <Show
          when={available().length > 0}
          fallback={
            <div class="space-y-4">
              <p class="text-body text-mute">
                Connect a service first. A backup saves that service's playlists
                and library, plus the history stored in Spotistats.
              </p>
              <a
                href="/settings/connections"
                class="inline-flex h-11 items-center rounded-control bg-cobalt px-4 text-body font-semibold text-white no-underline hover:bg-cobalt/90"
              >
                Connect a service
              </a>
            </div>
          }
        >
          <div class="space-y-5">
            <ServicePicker
              legend="Service to back up"
              name="backup-service"
              options={options()}
              value={chosen()}
              onChange={setSelected}
            />

            <fieldset>
              <legend class="text-small font-semibold uppercase tracking-[0.12em] text-mute">
                Include
              </legend>
              <div class="mt-2 space-y-1">
                <For each={backupCategories(capabilities())}>
                  {(category) => (
                    <label
                      class={`flex items-start gap-3 rounded-control p-2 ${
                        category.available
                          ? "cursor-pointer hover:bg-prev/50"
                          : "cursor-not-allowed opacity-55"
                      }`}
                    >
                      <input
                        type="checkbox"
                        class="mt-0.5 size-5 shrink-0 accent-cobalt"
                        checked={include()[category.key]}
                        disabled={!category.available}
                        onChange={(event) =>
                          setInclude((current) => ({
                            ...current,
                            [category.key]: event.currentTarget.checked,
                          }))
                        }
                      />
                      <span class="min-w-0">
                        <span class="block text-body text-ink">
                          {category.label}
                        </span>
                        <Show when={category.key === "history"}>
                          <span class="block text-small text-mute">
                            Every play stored in Spotistats, from all services.
                          </span>
                        </Show>
                        <Show when={!category.available}>
                          <span class="block text-small text-mute">
                            Not available from {serviceName()}.
                          </span>
                        </Show>
                      </span>
                    </label>
                  )}
                </For>
              </div>
            </fieldset>

            <Show when={error()}>
              {(message) => <Alert tone="danger">{message()}</Alert>}
            </Show>
          </div>
        </Show>
      </DialogContent>
    </Dialog>
  );
}