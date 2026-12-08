import { createMemo, createSignal, For, onSettled, Show } from "solid-js";

import type { Config, ServiceId } from "~/api";
import type { JobRecord } from "~/api/jobs";
import { api, apiFailureMessage } from "~/client/api";
import { useSession } from "~/client/session";
import { serviceSummary } from "~/lib/library";
import { Alert } from "~/ui/Alert";
import { Button, buttonStyles } from "~/ui/Button";
import { ServiceIcon } from "~/ui/ServiceIcon";
import { serviceLabel } from "~/ui/services";

import { BackupDialog } from "~/components/library/BackupDialog";
import { ExportCard } from "~/components/library/ExportCard";
import { ImportCard } from "~/components/library/ImportCard";
import { JobsCard } from "~/components/library/JobsCard";
import { LastfmCard } from "~/components/library/LastfmCard";
import { RestoreCard } from "~/components/library/RestoreCard";
import { TransferCard } from "~/components/library/TransferCard";

/** The address that connects one more service to the signed-in account. */
function connectUrl(service: ServiceId): string {
  const query = new URLSearchParams({
    intent: "link",
    access: "read",
    return: "/library",
    tz: Intl.DateTimeFormat().resolvedOptions().timeZone,
  });

  return `/api/auth/${service}/start?${query.toString()}`;
}

const ArrowRight = () => (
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
    <path d="M5 12h14" />
    <path d="m13 6 6 6-6 6" />
  </svg>
);

/**
 * The Library hub (T31): back up, restore, import, export and transfer, with
 * every job that is running or finished in one list.
 *
 * The page is the account's own data, so it only renders behind a session. The
 * job list is the one piece loaded in the browser: it changes while the page is
 * open, and a dropped fetch must not blank a page that is otherwise static.
 */
export default function LibraryPage() {
  const session = useSession();
  const [jobs, setJobs] = createSignal<readonly JobRecord[]>([]);
  const [loadingJobs, setLoadingJobs] = createSignal(true);
  const [jobsError, setJobsError] = createSignal<string | null>(null);
  const [backupOpen, setBackupOpen] = createSignal(false);

  const snapshot = createMemo(() => {
    const state = session.state();

    return state.status === "signed-in" ? state.data : null;
  });

  const config = createMemo((): Config | null => snapshot()?.flags ?? null);
  const identities = createMemo(() => snapshot()?.identities ?? []);

  const transfersOn = () => config()?.features["feature-transfers"] === true;
  const importsOn = () => config()?.features["feature-file-imports"] === true;

  // A paused service keeps its identity but cannot backfill: the card is only
  // useful while the flag is on (ARCHITECTURE §9).
  const lastfm = () =>
    config()?.services.lastfm.enabled === true
      ? (identities().find(
          (identity) =>
            identity.service === "lastfm" && identity.status !== "revoked",
        ) ?? null)
      : null;

  const enabledServices = (): readonly ServiceId[] => {
    const current = config();

    if (current === null) return [];

    return (Object.keys(current.services) as ServiceId[]).filter(
      (service) => current.services[service].enabled,
    );
  };

  const canBackup = () =>
    identities().some(
      (identity) =>
        identity.status !== "revoked" &&
        config()?.services[identity.service].enabled === true,
    );

  // Only the newest answer may replace the list: a slow reply from an earlier
  // refresh must not overwrite the job a click just started.
  let generation = 0;

  const reloadJobs = async () => {
    const mine = ++generation;

    try {
      const list = await api.jobs(20);

      if (mine !== generation) return;

      setJobs(list.jobs);
      setJobsError(null);
    } catch (error) {
      if (mine !== generation) return;

      setJobsError(apiFailureMessage(error));
    } finally {
      if (mine === generation) setLoadingJobs(false);
    }
  };

  onSettled(() => {
    void reloadJobs();
  });

  const started = (job: JobRecord) => {
    setJobs((current) => [job, ...current.filter((entry) => entry.id !== job.id)]);
  };

  return (
    <main class="page-enter mx-auto w-full max-w-[1440px] px-page py-8 md:py-10">
      <div class="flex flex-wrap items-end justify-between gap-x-6 gap-y-4">
        <div class="min-w-0">
          <h1 class="text-h2 text-ink">Library</h1>
          <p class="mt-2 max-w-[62ch] text-body text-mute">
            <Show
              when={identities().length > 0}
              fallback="Nothing is connected yet. Connect a service to import your history."
            >
              Everything we have kept for you, and everything you can do with it.
            </Show>
          </p>
        </div>

        <Show when={transfersOn() && identities().length > 0}>
          <a href="/library/transfer" class={buttonStyles("primary")}>
            <ArrowRight />
            Start a transfer
          </a>
        </Show>
      </div>

      <Show when={jobsError()}>
        {(message) => (
          <Alert tone="danger" class="mt-6">
            {message()}
          </Alert>
        )}
      </Show>

      <Show
        when={snapshot()}
        fallback={
          <p class="mt-8 text-body text-mute">
            Sign in to see the library you have kept.
          </p>
        }
      >
        <Show
          when={identities().length > 0}
          fallback={
            <EmptyLibrary
              services={enabledServices()}
              config={config()}
              importsOn={importsOn()}
              transfersOn={transfersOn()}
            />
          }
        >
          <div class="mt-8 grid gap-gap md:grid-cols-2 xl:grid-cols-4">
            <Show when={transfersOn()}>
              <div class="min-w-0 md:col-span-2">
                <TransferCard jobs={jobs} />
              </div>
            </Show>

            <section class="flex min-w-0 flex-col rounded-tile bg-surface p-pad">
              <h2 class="text-card-title font-semibold text-ink">
                Back up a service
              </h2>
              <p class="mt-2 flex-1 text-body text-mute">
                A zip file of every playlist and saved track, ready to restore
                later.
              </p>
              <Show
                when={canBackup()}
                fallback={
                  <p class="mt-4 text-small text-mute">Connect a service first</p>
                }
              >
                <Button
                  variant="secondary"
                  class="mt-4 w-full"
                  onClick={() => setBackupOpen(true)}
                >
                  Choose a service
                </Button>
              </Show>
            </section>

            <Show when={transfersOn() ? config() : null}>
              {(current) => (
                <RestoreCard
                  identities={identities()}
                  config={current()}
                  onStarted={started}
                />
              )}
            </Show>

            <Show when={importsOn()}>
              <div
                class={`min-w-0 md:col-span-2 ${
                  transfersOn() && lastfm() === null
                    ? "xl:col-span-4"
                    : "xl:col-span-3"
                }`}
              >
                <ImportCard onJobsChanged={() => void reloadJobs()} />
              </div>
            </Show>

            <Show when={lastfm()}>
              <LastfmCard
                identities={identities()}
                jobs={jobs}
                onStarted={started}
              />
            </Show>

            <ExportCard />

            <div class="min-w-0 md:col-span-2 xl:col-span-3">
              <JobsCard
                jobs={jobs}
                loading={loadingJobs()}
                onFinished={() => void reloadJobs()}
              />
            </div>
          </div>
        </Show>
      </Show>

      <Show when={config()}>
        {(current) => (
          <BackupDialog
            open={backupOpen()}
            onOpenChange={setBackupOpen}
            identities={identities()}
            config={current()}
            onStarted={started}
          />
        )}
      </Show>
    </main>
  );
}

/**
 * The first visit: connect a service, then the hub's sections light up.
 *
 * This is the only state where the Library needs a call to action of its own:
 * every section below reads something a connection supplies.
 */
function EmptyLibrary(props: {
  services: readonly ServiceId[];
  config: Config | null;
  transfersOn: boolean;
  importsOn: boolean;
}) {
  const capabilities = (service: ServiceId) =>
    props.config?.services[service].capabilities ?? null;

  const muted = [
    {
      title: "Transfer",
      body: "Move playlists between services once two are connected.",
    },
    {
      title: "Back up",
      body: "Download everything as a zip you can restore later.",
    },
    {
      title: "Import history",
      body: "Add plays from an export you already have.",
    },
  ];

  return (
    <>
      <section class="mt-8 rounded-tile bg-surface p-pad">
        <h2 class="text-card-title font-semibold text-ink">
          Connect a service
        </h2>
        <p class="mt-1 text-body text-mute">
          Pick the service your listening lives in. You can connect more than
          one and move music between them.
        </p>

        <ul class="mt-2">
          <For each={props.services}>
            {(service) => (
              <li class="flex items-center gap-3 border-b border-line py-3 last:border-0">
                <ServiceIcon service={service} size="sm" />
                <div class="min-w-0 flex-1">
                  <p class="text-body font-semibold text-ink">
                    {serviceLabel(service)}
                  </p>
                  <p class="text-small text-mute">
                    <Show
                      when={capabilities(service)}
                      fallback="Connect to see what it can do"
                    >
                      {/* The read belongs in JSX: calling the condition's
                          accessor in the callback body is an untracked read. */}
                      {(value) => <>{serviceSummary(value())}</>}
                    </Show>
                  </p>
                </div>
                <a
                  href={connectUrl(service)}
                  class={buttonStyles("secondary", "md", "shrink-0")}
                >
                  Connect
                </a>
              </li>
            )}
          </For>
        </ul>
      </section>

      <div class="mt-4 grid gap-gap md:grid-cols-3">
        <For
          each={muted.filter(
            (card) =>
              (card.title !== "Transfer" || props.transfersOn) &&
              (card.title !== "Import history" || props.importsOn),
          )}
        >
          {(card) => (
            <section class="rounded-tile bg-surface p-pad opacity-60">
              <h2 class="text-card-title font-semibold text-ink">
                {card.title}
              </h2>
              <p class="mt-2 text-body text-mute">{card.body}</p>
              <p class="mt-2 text-small text-mute">Connect a service first</p>
            </section>
          )}
        </For>
      </div>
    </>
  );
}