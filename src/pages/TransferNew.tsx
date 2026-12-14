import { useNavigate, useSearchParams } from "@solidjs/router";
import { For, Match, Show, Switch, createEffect, createMemo, createSignal, onSettled } from "solid-js";

import type { Capabilities, ServiceId, SessionIdentity } from "~/api";
import type { UploadResult } from "~/api/backups";
import type { JobRecord } from "~/api/jobs";
import type { TransferSourceList } from "~/api/transfers";
import { api, apiFailureMessage } from "~/client/api";
import { ensureWriteScopes, scopeUpgradeHref } from "~/client/scopes";
import { useSession } from "~/client/session";
import {
  transferApi,
  transferFailure,
  uploadArchive,
  type TransferFailure,
} from "~/client/transfer";
import {
  ArchiveRail,
  OptionsStep,
  ReadyRail,
  SelectionRail,
  SourceStep,
  TargetStep,
  TravelNote,
  WhatStep,
  WriteRail,
} from "~/components/transfer/WizardPanels";
import { ArrowLeftIcon, ArrowRightIcon, WarnIcon } from "~/components/transfer/icons";
import { StepSegments, Stepper, type Step } from "~/components/transfer/Stepper";
import {
  decodeTransferParams,
  draftProblem,
  enabledIdentities,
  draftService,
  estimateMinutes,
  initialDraft,
  playlistSelectionLabel,
  selectionCounts,
  shortJobId,
  stepIndex,
  transferParams,
  transferSteps,
  transferTitle,
  type TransferDraft,
  type TransferStepId,
} from "~/lib/transfer";
import { activeJobs } from "~/lib/unseen";
import { prefersReducedMotion } from "~/lib/motion";
import { Button } from "~/ui/Button";
import { serviceLabel } from "~/ui/services";

/**
 * The transfer wizard (ARCHITECTURE §7.2, DESIGN.md → Transfer wizard).
 *
 * Four screens and a press: where the library comes from, what to take, where
 * it goes, the last two options. The draft lives here so every screen can be
 * revisited without losing a choice; `src/lib/transfer.ts` validates it and
 * builds the request.
 */

const order: readonly TransferStepId[] = ["from", "what", "to", "options"];

const emptyCapabilities: Capabilities = {
  signIn: false,
  history: { api: "none", backfill: false, fileImport: false },
  nowPlaying: false,
  topLists: "none",
  library: {
    playlists: "none",
    likedTracks: "none",
    savedAlbums: "none",
    followedArtists: "none",
  },
  catalog: { isrc: false, search: false },
  writeBatch: "none",
};

export default function TransferNewPage() {
  const navigate = useNavigate();
  const session = useSession();

  /*
   * The step lives in the URL, so the phone's back gesture walks back through
   * the wizard (DESIGN.md → Transfer) and a reload keeps the screen someone
   * was on. The first screen has no parameter, which keeps the plain address
   * shareable.
   */
  const [searchParams, setSearchParams] = useSearchParams<{ step?: string }>();

  const stepFromQuery = (): TransferStepId =>
    order.find((id) => id === searchParams.step) ?? "from";

  const [step, setStep] = createSignal<TransferStepId>(stepFromQuery());
  const [draft, setDraft] = createSignal<TransferDraft>(initialDraft);
  const [sourceList, setSourceList] = createSignal<TransferSourceList | null>(null);
  const [sourceLoading, setSourceLoading] = createSignal(false);
  const [sourceError, setSourceError] = createSignal<string | null>(null);
  const [archive, setArchive] = createSignal<UploadResult | null>(null);
  const [archiveBusy, setArchiveBusy] = createSignal(false);
  const [archiveError, setArchiveError] = createSignal<string | null>(null);
  const [starting, setStarting] = createSignal(false);
  const [failure, setFailure] = createSignal<TransferFailure | null>(null);
  /** The jobs that filled the two slots, once a 409 asked for them. */
  const [runningJobs, setRunningJobs] = createSignal<readonly JobRecord[]>([]);

  let failureRef: HTMLDivElement | undefined;

  const index = () => stepIndex(step());
  const current = () => transferSteps[index()] ?? transferSteps[0];

  /** The connected services this account may use right now. */
  const usableIdentities = (): readonly SessionIdentity[] => {
    const state = session.state();

    if (state.status !== "signed-in") return [];

    const services = state.data.flags.services;

    return enabledIdentities(
      state.data.identities,
      (service) => services[service]?.enabled === true,
    );
  };

  const capabilities = (service: ServiceId): Capabilities => {
    const state = session.state();

    return state.status === "signed-in"
      ? (state.data.flags.services[service]?.capabilities ?? emptyCapabilities)
      : emptyCapabilities;
  };

  const sourceCapabilities = () => {
    const service = draftService(draft());

    return service === null ? null : capabilities(service);
  };

  const targetCapabilities = () => {
    const target = draft().target;

    return target === null ? null : capabilities(target);
  };

  const sourceName = () => {
    const value = draft();

    if (value.source === null) return "—";
    if (value.source.kind === "archive") return "A backup file";

    return serviceLabel(value.source.service);
  };

  const targetName = () => {
    const target = draft().target;

    return target === null ? "—" : serviceLabel(target);
  };

  const counts = createMemo(() => selectionCounts(draft(), sourceList()));

  const steps = createMemo<readonly Step[]>(() =>
    transferSteps.map((item, position) => ({
      label: item.label,
      state:
        position < index() ? "done" : position === index() ? "current" : "upcoming",
    })),
  );

  const problem = () => draftProblem(draft(), sourceCapabilities(), targetCapabilities());

  const canContinue = (): boolean => {
    switch (step()) {
      case "from": {
        const source = draft().source;

        if (source === null) return false;
        if (source.kind === "archive") return archive() !== null;

        // The library's playlists decide what step 2 can offer, so the step
        // does not hand over until the source has answered or failed.
        return (
          !sourceLoading() &&
          sourceError() === null &&
          sourceList() !== null
        );
      }
      case "what":
        return (
          draft().playlists === "all" ||
          draft().playlists.length > 0 ||
          draft().likedTracks ||
          draft().savedAlbums ||
          draft().followedArtists
        );
      case "to":
        return draft().target !== null;
      case "options":
        return problem() === null;
      case "start":
        return false;
    }
  };

  onSettled(() => {
    // The connection list is the one thing a wizard must see fresh: a service
    // may have been connected in another tab since this page was rendered.
    void api
      .session()
      .then((data) => session.set(data))
      .catch(() => {
        // The server render already gave a usable answer.
      });
  });

  const loadSources = async (service: ServiceId) => {
    setSourceLoading(true);
    setSourceError(null);
    // A new source's list replaces the old one; keeping it would let Continue
    // carry another library's playlists into the next step.
    setSourceList(null);

    try {
      setSourceList(await transferApi.sources(service));
    } catch (error) {
      setSourceList(null);
      setSourceError(apiFailureMessage(error));
    } finally {
      setSourceLoading(false);
    }
  };

  let loadedFor: ServiceId | null = null;

  const retrySources = () => {
    const service = draftService(draft());

    if (service === null) return;

    loadedFor = service;
    void loadSources(service);
  };

  createEffect(
    () => draftService(draft()),
    (service) => {
      if (service === null) {
        // An archive already carries its own counts; the upload answered them.
        setSourceList(null);
        loadedFor = null;

        return;
      }

      // The rail's counts are wanted on the options screen too, so the source
      // is read as soon as it is chosen rather than when step 2 opens.

      if (loadedFor === service) return;

      loadedFor = service;
      void loadSources(service);
    },
  );

  // The query is the step's home: the back gesture reads it, and so does a
  // reload. Following it here keeps the signal and the address in step.
  createEffect(
    () => searchParams.step,
    () => {
      setStep(stepFromQuery());
    },
  );

  const go = (id: TransferStepId) => {
    setStep(id);
    setFailure(null);
    setRunningJobs([]);
    setSearchParams({ step: id === "from" ? undefined : id });

    if (typeof window !== "undefined") {
      document.getElementById("transfer-title")?.focus({ preventScroll: true });
      window.scrollTo({ top: 0 });
    }
  };

  const next = () => {
    const following = order[order.indexOf(step()) + 1];

    if (following !== undefined) go(following);
  };

  const back = () => {
    const previous = order[order.indexOf(step()) - 1];

    if (previous !== undefined) go(previous);
  };

  const onArchive = async (file: File | null) => {
    if (file === null) return;

    setArchiveBusy(true);
    setArchiveError(null);

    const outcome = await uploadArchive(file);

    setArchiveBusy(false);

    if (!outcome.ok) {
      setArchive(null);
      setArchiveError(outcome.message);

      return;
    }

    setArchive(outcome.upload);
  };

  const start = async () => {
    const target = draft().target;

    if (target === null) return;

    const blocked = problem();

    if (blocked !== null) {
      setFailure({ kind: "invalid", message: blocked.message });

      return;
    }

    const scope = ensureWriteScopes(target, "/library/transfer", {
      identities: usableIdentities(),
    });

    if (scope === "redirecting") return;

    if (scope === "missing") {
      setFailure({
        kind: "invalid",
        message: `Connect ${serviceLabel(target)} before transferring into it.`,
      });

      return;
    }

    const payload = transferParams(draft(), archive()?.uploadId ?? null);

    if (payload === null) {
      setFailure({ kind: "invalid", message: "Choose a backup file to restore." });

      return;
    }

    setStarting(true);
    setFailure(null);

    try {
      const job = await transferApi.create(payload);

      navigate(`/library/jobs/${job.id}`);
    } catch (error) {
      const refused = transferFailure(error);

      setFailure(refused);

      // The task asks for the two running transfers by name, so a 409 reads
      // the job list instead of only saying "Library".
      if (refused.kind === "active-jobs") {
        void transferApi
          .jobs(50)
          .then((answer) => setRunningJobs(activeJobs(answer.jobs)))
          .catch(() => setRunningJobs([]));
      }
    } finally {
      setStarting(false);
    }
  };

  /*
   * The banner sits below the screens, and on a phone the sticky footer hides
   * it: without this a sighted phone user sees nothing happen when Start is
   * refused. Bringing it into view is what `role="alert"` already does for a
   * screen reader.
   */
  createEffect(
    () => failure(),
    (current) => {
      if (current === null || failureRef === undefined) return;

      failureRef.scrollIntoView({
        block: "center",
        behavior: prefersReducedMotion() ? "auto" : "smooth",
      });
    },
  );

  const stepNote = () => `Step ${index() + 1} of 5`;

  const mobileNote = () => {
    if (step() !== "what") return stepNote();

    const upload = archive();

    if (upload !== null) {
      return `${upload.counts.playlists.toLocaleString("en-GB")} playlists in the backup`;
    }

    return `${playlistSelectionLabel(draft(), counts().playlistsTotal)} · ${counts().tracks.toLocaleString("en-GB")} tracks`;
  };

  return (
    <main class="page-enter flex min-h-[calc(100dvh-56px)] flex-col md:min-h-0">
      <div class="mx-auto w-full max-w-[1440px] flex-1 px-page pt-5 md:pt-8">
        <nav aria-label="Breadcrumb" class="hidden items-center gap-2 text-small text-mute md:flex">
          <a href="/library" class="no-underline transition-colors hover:text-ink">
            Library
          </a>
          <span aria-hidden="true">›</span>
          <span class="text-ink">Transfer</span>
        </nav>

        <a
          href="/library"
          class="touch-target -ml-2 inline-flex items-center gap-2 px-2 text-small text-mute no-underline md:hidden"
        >
          <ArrowLeftIcon class="size-4" />
          Transfer
        </a>

        <div class="mt-5 md:mt-7">
          <Stepper
            steps={steps()}
            label="Transfer steps"
            class="hidden md:flex"
            onSelect={(position) => {
              const chosen = order[position];

              if (chosen !== undefined) go(chosen);
            }}
          />
          <StepSegments
            steps={steps()}
            caption={stepNote()}
            aside={current().label}
            class="md:hidden"
          />
        </div>

        <h1
          id="transfer-title"
          tabindex="-1"
          class="mt-5 text-h2 text-ink outline-none md:mt-7"
        >
          {current().title}
        </h1>
        <p class="mt-2 max-w-[70ch] text-body text-mute">{current().subtitle}</p>

        <div class="mt-6 md:mt-8">
          <Switch>
            <Match when={step() === "from"}>
              <SourceStep
                identities={usableIdentities()}
                capabilities={capabilities}
                draft={draft()}
                onDraft={setDraft}
                archive={archive()}
                archiveBusy={archiveBusy()}
                archiveError={archiveError()}
                onArchive={(file) => void onArchive(file)}
                sourceError={sourceError()}
                sourceLoading={sourceLoading()}
                onRetrySource={retrySources}
              />
              <Show when={sourceLoading()}>
                <p class="mt-4 text-small text-mute" role="status">
                  Reading your library. Large libraries can take a minute.
                </p>
              </Show>
            </Match>
            <Match when={step() === "what"}>
              <div class="grid gap-gap lg:grid-cols-[minmax(0,1fr)_320px]">
                <WhatStep
                  draft={draft()}
                  onDraft={setDraft}
                  sourceList={sourceList()}
                  archive={archive()}
                  loading={sourceLoading()}
                  error={sourceError()}
                  onRetry={retrySources}
                  capabilities={capabilities}
                  targetCapabilities={targetCapabilities()}
                />
                <aside class="space-y-gap">
                  <Show
                    when={archive()}
                    fallback={<SelectionRail draft={draft()} counts={counts()} />}
                  >
                    {(upload) => <ArchiveRail upload={upload()} />}
                  </Show>
                  <TravelNote />
                </aside>
              </div>
            </Match>
            <Match when={step() === "to"}>
              <div class="grid gap-gap lg:grid-cols-[minmax(0,1fr)_320px]">
                <TargetStep
                  identities={usableIdentities()}
                  capabilities={capabilities}
                  draft={draft()}
                  onDraft={setDraft}
                />
                <aside class="space-y-gap">
                  <WriteRail target={draft().target} />
                </aside>
              </div>
            </Match>
            <Match when={step() === "options"}>
              <div class="grid gap-gap lg:grid-cols-[minmax(0,1fr)_320px]">
                <OptionsStep draft={draft()} onDraft={setDraft} />
                <aside class="space-y-gap">
                  <ReadyRail
                    sourceName={sourceName()}
                    targetName={targetName()}
                    counts={counts()}
                    minutes={estimateMinutes(counts().tracks)}
                  />
                </aside>
              </div>
            </Match>
          </Switch>
        </div>

        <Show when={failure()}>
          {(value) => (
            <div
              ref={failureRef}
              role="alert"
              class="mt-6 flex items-start gap-3 rounded-tile bg-down-bg px-4 py-3 text-small text-down"
            >
              <WarnIcon class="mt-0.5 size-4" />
              <div class="min-w-0">
                <p class="font-medium">{failureMessage(value())}</p>
                <Show when={value().kind === "active-jobs"}>
                  <Show
                    when={runningJobs().length > 0}
                    fallback={
                      <a href="/library" class="mt-1 inline-block underline underline-offset-2">
                        See the transfers already running
                      </a>
                    }
                  >
                    <ul class="mt-1 space-y-1">
                      <For each={runningJobs()}>
                        {(job) => (
                          <li>
                            <a
                              href={`/library/jobs/${job.id}`}
                              class="underline underline-offset-2"
                            >
                              {transferTitle(decodeTransferParams(job.params))}{" "}
                              <span class="font-mono text-mono-data">
                                {shortJobId(job.id)}
                              </span>
                            </a>
                          </li>
                        )}
                      </For>
                    </ul>
                  </Show>
                </Show>
                <Show when={value().kind === "scopes" && draft().target !== null}>
                  <a
                    href={scopeUpgradeHref(draft().target ?? "spotify", "/library/transfer")}
                    class="mt-1 inline-block underline underline-offset-2"
                  >
                    Grant permission
                  </a>
                </Show>
              </div>
            </div>
          )}
        </Show>

        <Show when={step() === "options" && problem()}>
          {(value) => (
            <p class="mt-4 text-small text-down" role="status">
              {value().message}
            </p>
          )}
        </Show>
      </div>

      <div class="sticky bottom-0 z-20 mt-8 border-t border-line bg-paper/95 pb-[var(--safe-bottom)] backdrop-blur-sm">
        <div class="mx-auto flex w-full max-w-[1440px] items-center justify-between gap-4 px-page py-3">
          <div class="flex min-w-0 items-center gap-4">
            <Button
              variant="ghost"
              size="md"
              onClick={back}
              disabled={index() === 0}
              class="max-md:px-2"
            >
              <ArrowLeftIcon class="size-4" />
              <span class="max-md:sr-only">Back</span>
            </Button>
            <p class="hidden text-small text-mute sm:block">{stepNote()}</p>
            <p class="min-w-0 text-small text-mute sm:hidden">{mobileNote()}</p>
          </div>

          <Show
            when={step() === "options"}
            fallback={
              <Button
                variant="primary"
                size="md"
                onClick={next}
                disabled={!canContinue()}
                class="shrink-0"
              >
                Continue
                <ArrowRightIcon class="size-4" />
              </Button>
            }
          >
            <Button
              variant="primary"
              size="md"
              onClick={() => void start()}
              disabled={!canContinue()}
              loading={starting()}
              class="shrink-0 max-md:flex-1"
            >
              Start transfer
              <ArrowRightIcon class="size-4" />
            </Button>
          </Show>
        </div>
      </div>
    </main>
  );
}

/** The sentence a refused start shows under the screens. */
function failureMessage(failure: TransferFailure): string {
  switch (failure.kind) {
    case "active-jobs":
      return `You already have ${failure.limit} transfers running. Wait for one to finish before starting another.`;
    case "scopes":
      return `${serviceLabel(failure.service)} needs permission before we can write to it.`;
    case "unsupported":
      return `${serviceLabel(failure.service)} can't take ${failure.capability}. Go back and untick it.`;
    case "invalid":
    case "generic":
      return failure.message;
  }
}
