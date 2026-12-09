import { createMemo, createSignal, For, onSettled, Show } from "solid-js";

import type { Config, ServiceId } from "~/api";
import type { JobRecord } from "~/api/jobs";
import { capture } from "~/client/analytics";
import { api, apiFailureMessage } from "~/client/api";
import { useSession } from "~/client/session";
import { serviceSummary } from "~/lib/library";
import { buttonStyles } from "~/ui/Button";
import { ServiceIcon } from "~/ui/ServiceIcon";
import { serviceLabel } from "~/ui/services";

import { BackupDialog } from "~/components/library/BackupDialog";
import { ExportRow } from "~/components/library/ExportRow";
import { HistoryCard } from "~/components/library/HistoryCard";
import { ImportDialog } from "~/components/library/ImportDialog";
import { JobsCard } from "~/components/library/JobsCard";
import { KeepCopyCard } from "~/components/library/KeepCopyCard";
import { LastfmRow } from "~/components/library/LastfmRow";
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

/**
 * The Library hub (T31), in three tiers:
 *
 * 1. The two main jobs: move music between services (the one cobalt tile) and
 *    keep a copy (back up, restore).
 * 2. A quiet list for listening history: import (a dialog), Last.fm backfill
 *    and export.
 * 3. Recent activity: every job that is running or finished.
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
  const [importOpen, setImportOpen] = createSignal(false);
  const [importRunning, setImportRunning] = createSignal(false);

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

  /** Distinct live services, for the transfer tile's "connect another" hint. */
  const connectedServices = () =>
    new Set(
      identities()
        .filter(
          (identity) =>
            identity.status !== "revoked" &&
            config()?.services[identity.service].enabled === true,
        )
        .map((identity) => identity.service),
    ).size;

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
    if (snapshot() !== null) capture("library_viewed", {});

    void reloadJobs();
  });

  const started = (job: JobRecord) => {
    setJobs((current) => [job, ...current.filter((entry) => entry.id !== job.id)]);
  };

  return (
    <main class="page-enter mx-auto w-full max-w-[1440px] px-page py-8 md:py-10">
      <h1 class="text-h2 text-ink">Library</h1>
      <p class="mt-2 max-w-[62ch] text-body text-mute">
        <Show
          when={identities().length > 0}
          fallback="Connect a service to move, back up and import your music."
        >
          Move your music, keep a copy and manage your listening history.
        </Show>
      </p>

      <Show
        when={snapshot()}
        fallback={
          <p class="mt-8 text-body text-mute">
            Sign in to see your library.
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
          <div
            class={`mt-8 grid gap-gap ${
              transfersOn() ? "lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]" : ""
            }`}
          >
            <Show when={transfersOn()}>
              <TransferCard jobs={jobs} connectedServices={connectedServices()} />
            </Show>

            <KeepCopyCard
              identities={identities()}
              config={config()}
              canBackup={canBackup()}
              restoreOn={transfersOn()}
              onBackup={() => setBackupOpen(true)}
              onStarted={started}
            />
          </div>

          <div class="mt-gap grid items-start gap-gap lg:grid-cols-2">
            <HistoryCard
              importsOn={importsOn()}
              importRunning={importRunning()}
              onImport={() => setImportOpen(true)}
            >
              <Show when={lastfm()}>
                <LastfmRow
                  identities={identities()}
                  jobs={jobs}
                  onStarted={started}
                />
              </Show>
              <ExportRow />
            </HistoryCard>

            <JobsCard
              jobs={jobs}
              loading={loadingJobs()}
              error={jobsError()}
              onRetry={() => void reloadJobs()}
              onFinished={() => void reloadJobs()}
            />
          </div>

          <Show when={importsOn()}>
            <ImportDialog
              open={importOpen()}
              onOpenChange={setImportOpen}
              onJobsChanged={() => void reloadJobs()}
              onRunningChange={setImportRunning}
            />
          </Show>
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
 * The first visit: connect a service, with a short note of what that unlocks.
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

  const later = [
    ...(props.transfersOn
      ? ["Move playlists and liked songs between services"]
      : []),
    "Back up your library as a file you can restore",
    ...(props.importsOn
      ? ["Import plays from Spotify, Apple Music or YouTube exports"]
      : []),
  ];

  return (
    <section class="mt-8 grid min-w-0 gap-6 rounded-tile bg-surface p-pad lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)] lg:gap-10">
      <div class="min-w-0">
        <h2 class="text-[1.375rem] font-bold leading-tight tracking-[-0.02em] text-ink">
          Connect a service
        </h2>
        <p class="mt-1 text-body text-mute">
          Start with the one you listen on. Connect a second to move music
          between them.
        </p>

        <Show
          when={props.services.length > 0}
          fallback={
            <p class="mt-4 text-body text-mute">
              No services can be connected right now. Try again later.
            </p>
          }
        >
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
        </Show>
      </div>

      <div class="min-w-0 rounded-control bg-paper p-4">
        <h3 class="text-small font-semibold text-ink">Once you're connected</h3>
        <ul class="mt-3 space-y-2.5">
          <For each={later}>
            {(line) => (
              <li class="flex items-start gap-2.5 text-small text-mute">
                <span
                  aria-hidden="true"
                  class="mt-1.5 size-1.5 shrink-0 rounded-pill bg-cobalt"
                />
                {line}
              </li>
            )}
          </For>
        </ul>
      </div>
    </section>
  );
}
