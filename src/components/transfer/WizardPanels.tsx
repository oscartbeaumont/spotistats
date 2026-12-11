import { Checkbox, CheckboxIndicator } from "@ui-sdk/solid/checkbox";
import { Input } from "@ui-sdk/solid/input";
import { For, Show, createMemo, createSignal } from "solid-js";

import type { Capabilities, ServiceId, SessionIdentity } from "~/api";
import type { UploadResult } from "~/api/backups";
import type { TransferSourceList } from "~/api/transfers";
import { writeScopeStatus } from "~/client/scopes";
import { syncedLabel } from "~/layout/AppShell";
import { Alert } from "~/ui/Alert";
import { Button } from "~/ui/Button";
import { serviceLabel } from "~/ui/services";
import { ServiceIcon } from "~/ui/ServiceIcon";
import { Switch } from "~/ui/Switch";
import { Skeleton } from "~/ui/Skeleton";
import {
  categoryLabels,
  chooseSource,
  chooseTarget,
  draftService,
  librarySummary,
  playlistName,
  selectedPlaylists,
  setAllPlaylists,
  sourceAvailability,
  targetAvailability,
  togglePlaylist,
  transferTargets,
  type Category,
  type SelectionCounts,
  type TransferDraft,
} from "~/lib/transfer";

import { CheckIcon, FileIcon, SearchIcon } from "./icons";
import { IconBubble, Pill, SelectCard } from "./SelectCard";

/**
 * The four lead-up screens of the transfer wizard.
 *
 * Each panel receives the draft and writes a new one; the page owns the step
 * and the data the panels read, so a screen can be reviewed without the
 * wizard's history.
 */

/** Step 1: connected services, plus the backup-file path. */
export function SourceStep(props: {
  identities: readonly SessionIdentity[];
  capabilities: (service: ServiceId) => Capabilities;
  draft: TransferDraft;
  onDraft: (draft: TransferDraft) => void;
  archive: UploadResult | null;
  archiveBusy: boolean;
  archiveError: string | null;
  onArchive: (file: File | null) => void;
  /** Why the chosen service's library could not be read; null when it could. */
  sourceError: string | null;
  sourceLoading: boolean;
  onRetrySource: () => void;
}) {
  const selected = () =>
    props.draft.source?.kind === "service"
      ? props.draft.source.service
      : props.draft.source?.kind === "archive"
        ? "archive"
        : null;

  const choose = (value: string) => {
    const source =
      value === "archive"
        ? ({ kind: "archive" } as const)
        : ({ kind: "service", service: value as ServiceId } as const);

    props.onDraft(
      chooseSource(
        props.draft,
        source,
        source.kind === "service" ? props.capabilities(source.service) : null,
      ),
    );
  };

  return (
    <div class="grid gap-gap md:grid-cols-2">
      <Show when={props.identities.length === 0}>
        <section class="rounded-tile bg-surface p-pad md:col-span-2">
          <h2 class="text-body font-semibold text-ink">
            No services connected yet
          </h2>
          <p class="mt-1 text-small text-mute">
            Connect the service your playlists live in, then come back here. A
            backup file works without one.
          </p>
          <a
            href="/settings/connections"
            class="mt-3 inline-flex text-small font-medium text-cobalt no-underline"
          >
            Connect a service
          </a>
        </section>
      </Show>

      <For each={props.identities}>
        {(identity) => {
          const caps = () => props.capabilities(identity.service);
          const readable = () => sourceAvailability(identity.service, caps(), "playlists").available;
          const scopes = () => writeScopeStatus(identity.service, identity);
          const id = `source-${identity.service}`;

          return (
            <SelectCard
              id={id}
              name="transfer-source"
              value={identity.service}
              selected={selected() === identity.service}
              disabled={!readable()}
              onSelect={choose}
              title={serviceLabel(identity.service)}
              subtitle={librarySummary(caps())}
              icon={
                <IconBubble>
                  <ServiceIcon service={identity.service} size="sm" tone="bare" />
                </IconBubble>
              }
              status={
                readable()
                  ? { label: "Connected", tone: "up" }
                  : { label: "No library", tone: "quiet" }
              }
              note={
                readable() ? (
                  `${scopes() === "ready" ? "Read and write access" : "Read only. You can grant write access in Settings."} · ${syncedLabel(identity.lastSyncAt)}`
                ) : (
                  <span class="text-down">
                    {serviceLabel(identity.service)} has listening history but no
                    playlists to move.
                  </span>
                )
              }
              aside={
                <Show when={!readable()}>
                  <details class="relative">
                    <summary class="cursor-pointer list-none text-small font-medium text-cobalt">
                      Why?
                    </summary>
                    <p class="mt-2 max-w-[30ch] rounded-control bg-prev px-3 py-2 text-small text-ink">
                      {serviceLabel(identity.service)} only records what you play. It
                      has no playlists, liked songs or saved albums to read.
                    </p>
                  </details>
                </Show>
              }
            />
          );
        }}
      </For>

      <SelectCard
        id="source-archive"
        name="transfer-source"
        value="archive"
        selected={selected() === "archive"}
        onSelect={choose}
        title="A backup file"
        subtitle="A Spotistats zip you downloaded earlier"
        icon={
          <IconBubble>
            <FileIcon class="size-5" />
          </IconBubble>
        }
        status={{ label: props.archive === null ? "Upload" : "Ready", tone: props.archive === null ? "quiet" : "up" }}
        note={
          props.archive === null
            ? "Restores exactly what the backup contains."
            : `${props.archive.filename} · ${props.archive.counts.playlists.toLocaleString("en-GB")} playlists, ${props.archive.counts.likedTracks.toLocaleString("en-GB")} liked songs`
        }
      >
        <div class="space-y-3">
          <label class="block">
            <span class="mb-1.5 block text-small font-medium text-ink">
              {props.archive === null ? "Choose the archive" : "Choose another archive"}
            </span>
            <input
              type="file"
              accept=".zip,.json,.json.gz,.gz,application/zip,application/json,application/gzip"
              disabled={props.archiveBusy}
              onChange={(event) => {
                props.onArchive(event.currentTarget.files?.[0] ?? null);
                event.currentTarget.value = "";
              }}
              class="block w-full cursor-pointer rounded-control border border-line bg-surface px-3 py-2 text-small text-ink file:mr-3 file:rounded-[5px] file:border-0 file:bg-prev file:px-2.5 file:py-1 file:text-small file:font-medium file:text-ink"
            />
          </label>
          <Show when={props.archiveBusy}>
            <p class="text-small text-mute" role="status">
              Reading the archive…
            </p>
          </Show>
          <Show when={props.archiveError}>
            {(message) => (
              <p class="text-small text-down" role="alert">
                {message()}
              </p>
            )}
          </Show>
        </div>
      </SelectCard>

      <Show when={props.sourceError}>
        {(message) => (
          <Alert tone="danger" class="md:col-span-2">
            <p>We couldn't read that library. {message()}</p>
            <Button
              variant="secondary"
              size="sm"
              class="mt-3"
              loading={props.sourceLoading}
              onClick={() => props.onRetrySource()}
            >
              Try again
            </Button>
          </Alert>
        )}
      </Show>
    </div>
  );
}

/** Step 2: playlists and the three library categories. */
export function WhatStep(props: {
  draft: TransferDraft;
  onDraft: (draft: TransferDraft) => void;
  sourceList: TransferSourceList | null;
  /** Set when the source is an uploaded archive, which defines its own items. */
  archive: UploadResult | null;
  loading: boolean;
  error: string | null;
  onRetry: () => void;
  capabilities: (service: ServiceId) => Capabilities;
  targetCapabilities: Capabilities | null;
}) {
  const [query, setQuery] = createSignal("");

  const playlists = () => props.sourceList?.playlists ?? [];
  const visible = createMemo(() => {
    const needle = query().trim().toLowerCase();

    return needle === ""
      ? playlists()
      : playlists().filter((playlist) => playlist.name.toLowerCase().includes(needle));
  });

  const chosen = () => new Set(selectedPlaylists(props.draft, playlists()).map((playlist) => playlist.id));
  const allChosen = () =>
    playlists().length > 0 &&
    (props.draft.playlists === "all" || chosen().size === playlists().length);

  const source = () => draftService(props.draft);

  const availability = (category: Category) => {
    const service = source();
    const fromAnswer = sourceAvailability(
      service ?? "spotify",
      service === null ? null : props.capabilities(service),
      category,
    );

    if (!fromAnswer.available || props.targetCapabilities === null) return fromAnswer;

    return targetAvailability(
      props.draft.target ?? "spotify",
      props.targetCapabilities,
      category,
    );
  };

  const categoryCount = (category: "likedTracks" | "savedAlbums" | "followedArtists") =>
    props.sourceList?.counts[category];

  if (props.archive !== null) {
    return <ArchiveSummary upload={props.archive} />;
  }

  return (
    <div class="min-w-0">
      <Show
        when={!props.error}
        fallback={
          <Alert tone="danger">
            <p>{props.error}</p>
            <Button
              variant="secondary"
              size="sm"
              class="mt-3"
              loading={props.loading}
              onClick={() => props.onRetry()}
            >
              Try again
            </Button>
          </Alert>
        }
      >
        <div class="relative mb-4">
          <SearchIcon class="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-mute" />
          <Input
            type="search"
            value={query()}
            onValueChange={(value) => setQuery(value ?? "")}
            aria-label="Search your playlists"
            placeholder="Search your playlists"
            class="w-full pl-10"
          />
        </div>

        <section class="rounded-tile bg-surface" aria-labelledby="transfer-playlists">
          <header class="flex items-center justify-between gap-4 px-pad pb-2 pt-pad">
            <h2 id="transfer-playlists" class="text-card-title font-semibold text-ink">
              Playlists · {playlists().length.toLocaleString("en-GB")}
            </h2>
            <Show when={playlists().length > 0}>
              <button
                type="button"
                onClick={() => props.onDraft(setAllPlaylists(props.draft, playlists(), !allChosen()))}
                class="text-small font-medium text-cobalt"
              >
                {allChosen() ? "Clear all" : "Select all"}
              </button>
            </Show>
          </header>

          <Show
            when={!props.loading}
            fallback={
              <div class="space-y-3 px-pad pb-pad" aria-hidden="true">
                <For each={[0, 1, 2, 3, 4]}>
                  {() => <Skeleton class="h-9 w-full" />}
                </For>
              </div>
            }
          >
            <Show
              when={visible().length > 0}
              fallback={
                <div class="border-t border-line px-pad py-8 text-center">
                  <p class="text-body font-medium text-ink">
                    {query() === "" ? "No playlists to move" : "No playlists match"}
                  </p>
                  <p class="mt-1 text-small text-mute">
                    {query() === ""
                      ? "This library has no playlists. You can still move the items below."
                      : "Try a different word, or clear the search."}
                  </p>
                </div>
              }
            >
              <ul class="divide-y divide-line border-t border-line">
                <For each={visible()}>
                  {(playlist) => (
                    <li>
                      <label class="flex min-h-12 cursor-pointer items-center gap-3 px-pad py-2">
                        <Checkbox
                          checked={chosen().has(playlist.id)}
                          name="transfer-playlist"
                          value={playlist.id}
                          onCheckedChange={(next) =>
                            props.onDraft(
                              togglePlaylist(
                                props.draft,
                                playlists(),
                                playlist.id,
                                next === true,
                              ),
                            )
                          }
                        >
                          <CheckboxIndicator>
                            <CheckIcon class="size-3.5" />
                          </CheckboxIndicator>
                        </Checkbox>
                        <span class="min-w-0 flex-1 truncate text-body text-ink">
                          {playlist.name}
                        </span>
                        <span class="shrink-0 font-mono text-mono-data text-mute">
                          {(playlist.trackCount ?? 0).toLocaleString("en-GB")} tracks
                        </span>
                      </label>
                    </li>
                  )}
                </For>
              </ul>
            </Show>
          </Show>

          <Show when={playlists().length > 0}>
            <p class="border-t border-line px-pad py-2 text-small text-mute">
              {props.draft.playlists === "all"
                ? `All ${playlists().length} playlists`
                : `${chosen().size} of ${playlists().length} selected`}
            </p>
          </Show>
        </section>

        <section class="mt-gap rounded-tile bg-surface" aria-labelledby="transfer-library">
          <header class="px-pad pb-2 pt-pad">
            <h2 id="transfer-library" class="text-card-title font-semibold text-ink">
              Library
            </h2>
          </header>
          <ul class="divide-y divide-line border-t border-line">
            <For each={["likedTracks", "savedAlbums", "followedArtists"] as const}>
              {(category) => {
                const answer = () => availability(category);
                const count = () => categoryCount(category) ?? 0;

                return (
                  <li>
                    <label
                      class={`flex min-h-12 items-center gap-3 px-pad py-2 ${
                        answer().available ? "cursor-pointer" : "cursor-not-allowed"
                      }`}
                    >
                      <Checkbox
                        checked={props.draft[category] && answer().available}
                        disabled={!answer().available}
                        name={`transfer-${category}`}
                        onCheckedChange={(next) =>
                          props.onDraft({ ...props.draft, [category]: next === true })
                        }
                      >
                        <CheckboxIndicator>
                          <CheckIcon class="size-3.5" />
                        </CheckboxIndicator>
                      </Checkbox>
                      <span class="min-w-0 flex-1">
                        <span class="block text-body text-ink">{categoryLabels[category]}</span>
                        <Show when={!answer().available}>
                          <span class="mt-0.5 block text-small text-down">
                            {answer().reason}
                          </span>
                        </Show>
                      </span>
                      <span class="shrink-0 font-mono text-mono-data text-mute">
                        {count().toLocaleString("en-GB")}
                      </span>
                    </label>
                  </li>
                );
              }}
            </For>
          </ul>
        </section>
      </Show>
    </div>
  );
}

/** Step 3: services that can take the library. */
export function TargetStep(props: {
  identities: readonly SessionIdentity[];
  capabilities: (service: ServiceId) => Capabilities;
  draft: TransferDraft;
  onDraft: (draft: TransferDraft) => void;
}) {
  const source = () => draftService(props.draft);

  const targets = () => {
    const connected = props.identities.map((identity) => identity.service);
    const writable = transferTargets(connected, props.capabilities, source());

    return writable.flatMap((service) => {
      const identity = props.identities.find((value) => value.service === service);

      return identity === undefined ? [] : [identity];
    });
  };

  const choose = (value: string) =>
    props.onDraft(
      chooseTarget(props.draft, value as ServiceId, props.capabilities(value as ServiceId)),
    );

  return (
    <div class="grid gap-gap md:grid-cols-2">
      <For each={targets()}>
        {(identity) => {
          const scopes = () => writeScopeStatus(identity.service, identity);
          const ready = () => scopes() !== "upgrade";
          const id = `target-${identity.service}`;
          const account = () =>
            identity.email ?? identity.displayName ?? "this account";

          return (
            <SelectCard
              id={id}
              name="transfer-target"
              value={identity.service}
              selected={props.draft.target === identity.service}
              onSelect={choose}
              title={serviceLabel(identity.service)}
              subtitle={`Connected as ${account()}`}
              icon={
                <IconBubble>
                  <ServiceIcon service={identity.service} size="sm" tone="bare" />
                </IconBubble>
              }
              status={
                ready()
                  ? { label: "Can create playlists", tone: "up" }
                  : { label: "Needs permission", tone: "down" }
              }
              note={
                ready()
                  ? "New playlists are created in this account."
                  : "Reconnect to allow playlist access. Your history isn't affected."
              }
              noteTone={ready() ? "mute" : "danger"}
              aside={
                <Show when={!ready()}>
                  <a
                    href={`/api/auth/${identity.service}/start?intent=scopes&access=write&return=%2Flibrary%2Ftransfer`}
                    class="text-small font-medium text-cobalt no-underline"
                  >
                    Reconnect
                  </a>
                </Show>
              }
            />
          );
        }}
      </For>

      <section class="rounded-tile bg-surface">
        <div class="flex items-start gap-4 p-4 md:p-[18px]">
          <IconBubble>
            <svg
              viewBox="0 0 24 24"
              class="size-5"
              fill="none"
              stroke="currentColor"
              stroke-width="1.8"
              stroke-linecap="round"
              aria-hidden="true"
            >
              <path d="M12 5v14" />
              <path d="M5 12h14" />
            </svg>
          </IconBubble>
          <div class="min-w-0 flex-1">
            <h3 class="text-body font-semibold text-ink">Connect another service</h3>
            <p class="mt-0.5 text-small text-mute">
              Add a service to transfer into
            </p>
          </div>
          <Pill>Add</Pill>
        </div>
        <div class="flex items-center justify-between gap-3 border-t border-line px-4 py-3 md:px-[18px]">
          <p class="text-small text-mute">Connect it in Settings, then come back here.</p>
          <a
            href="/settings/connections"
            class="shrink-0 text-small font-medium text-cobalt no-underline"
          >
            Connect
          </a>
        </div>
      </section>
    </div>
  );
}

/** Step 4: matching and the playlist prefix. */
export function OptionsStep(props: {
  draft: TransferDraft;
  onDraft: (draft: TransferDraft) => void;
}) {
  const preview = () => {
    const first = "Late night drive";
    const name = playlistName(props.draft.playlistPrefix, first);

    return name === first ? first : name;
  };

  return (
    <section class="rounded-tile bg-surface p-pad" aria-labelledby="transfer-matching">
      <h2 id="transfer-matching" class="text-card-title font-semibold text-ink">
        Matching
      </h2>

      <div class="mt-4 border-t border-line pt-4">
        <Switch
          label="Accept likely matches automatically"
          description="Likely matches are added without asking, and tracks we can't find are skipped. Turn this off to review them yourself before anything is written."
          checked={props.draft.autoAccept}
          onCheckedChange={(checked) =>
            props.onDraft({ ...props.draft, autoAccept: checked })
          }
        />
      </div>

      <div class="mt-4 border-t border-line pt-4">
        <label class="block" for="playlist-prefix">
          <span class="text-body font-medium text-ink">Playlist name prefix</span>
          <span class="mt-0.5 block text-small text-mute">
            Optional. Added to the start of each new playlist's name.
          </span>
        </label>
        <div class="mt-3 max-w-[420px]">
          <Input
            id="playlist-prefix"
            type="text"
            value={props.draft.playlistPrefix}
            onValueChange={(value) =>
              props.onDraft({ ...props.draft, playlistPrefix: value ?? "" })
            }
            placeholder="Moved from Spotify —"
            maxlength={100}
          />
        </div>
        <p class="mt-2 font-mono text-mono-data text-mute">
          Preview{" "}
          <span class="text-ink">{preview()}</span>
        </p>
      </div>
    </section>
  );
}

/** What an uploaded archive holds, in place of the source library's list. */
function ArchiveSummary(props: { upload: UploadResult }) {
  return (
    <section class="min-w-0 rounded-tile bg-surface p-pad" aria-labelledby="transfer-archive">
      <h2 id="transfer-archive" class="text-card-title font-semibold text-ink">
        Everything in this backup
      </h2>
      <p class="mt-1 text-small text-mute">{props.upload.filename}</p>
      <dl class="mt-3 space-y-2 border-t border-line pt-3 text-small">
        <div class="flex items-baseline justify-between gap-3">
          <dt class="text-mute">Playlists</dt>
          <dd class="font-mono text-mono-data text-ink">
            {props.upload.counts.playlists.toLocaleString("en-GB")}
          </dd>
        </div>
        <div class="flex items-baseline justify-between gap-3">
          <dt class="text-mute">Liked songs</dt>
          <dd class="font-mono text-mono-data text-ink">
            {props.upload.counts.likedTracks.toLocaleString("en-GB")}
          </dd>
        </div>
        <div class="flex items-baseline justify-between gap-3">
          <dt class="text-mute">Saved albums</dt>
          <dd class="font-mono text-mono-data text-ink">
            {props.upload.counts.savedAlbums.toLocaleString("en-GB")}
          </dd>
        </div>
        <div class="flex items-baseline justify-between gap-3">
          <dt class="text-mute">Followed artists</dt>
          <dd class="font-mono text-mono-data text-ink">
            {props.upload.counts.followedArtists.toLocaleString("en-GB")}
          </dd>
        </div>
      </dl>
      <p class="mt-3 border-t border-line pt-3 text-small text-mute">
        A restore writes everything in the file, so there's nothing to choose.
      </p>
    </section>
  );
}

/** What a backup file holds, beside step 2. */
export function ArchiveRail(props: { upload: UploadResult }) {
  return (
    <section class="rounded-tile bg-surface p-pad" aria-labelledby="transfer-archive-rail">
      <h2 id="transfer-archive-rail" class="text-card-title font-semibold text-ink">
        From this backup
      </h2>
      <dl class="mt-3 space-y-2 text-small">
        <div class="flex items-baseline justify-between gap-3">
          <dt class="text-mute">Playlists</dt>
          <dd class="font-mono text-mono-data text-ink">
            {props.upload.counts.playlists.toLocaleString("en-GB")}
          </dd>
        </div>
        <div class="flex items-baseline justify-between gap-3">
          <dt class="text-mute">Liked songs</dt>
          <dd class="font-mono text-mono-data text-ink">
            {props.upload.counts.likedTracks.toLocaleString("en-GB")}
          </dd>
        </div>
        <div class="flex items-baseline justify-between gap-3">
          <dt class="text-mute">Albums and artists</dt>
          <dd class="font-mono text-mono-data text-ink">
            {(props.upload.counts.savedAlbums + props.upload.counts.followedArtists).toLocaleString("en-GB")}
          </dd>
        </div>
      </dl>
      <p class="mt-3 border-t border-line pt-3 text-small text-mute">
        Restores exactly what the file contains.
      </p>
    </section>
  );
}

/** The selection totals beside step 2. */
export function SelectionRail(props: {
  draft: TransferDraft;
  counts: SelectionCounts;
}) {
  return (
    <section class="rounded-tile bg-surface p-pad" aria-labelledby="transfer-selection">
      <h2 id="transfer-selection" class="text-card-title font-semibold text-ink">
        Your selection
      </h2>
      <dl class="mt-3 space-y-2 text-small">
        <div class="flex items-baseline justify-between gap-3">
          <dt class="text-mute">Playlists</dt>
          <dd class="font-mono text-mono-data text-ink">
            {props.counts.playlistsSelected} of {props.counts.playlistsTotal}
          </dd>
        </div>
        <div class="flex items-baseline justify-between gap-3">
          <dt class="text-mute">Tracks in playlists</dt>
          <dd class="font-mono text-mono-data text-ink">
            {props.counts.playlistTracks.toLocaleString("en-GB")}
          </dd>
        </div>
        <div class="flex items-baseline justify-between gap-3">
          <dt class="text-mute">{categoryLabels.likedTracks}</dt>
          <dd class="font-mono text-mono-data text-ink">
            {props.counts.likedTracks.toLocaleString("en-GB")}
          </dd>
        </div>
        <div class="flex items-baseline justify-between gap-3">
          <dt class="text-mute">{categoryLabels.savedAlbums}</dt>
          <dd class="font-mono text-mono-data text-ink">
            {props.counts.savedAlbums.toLocaleString("en-GB")}
          </dd>
        </div>
        <div class="flex items-baseline justify-between gap-3">
          <dt class="text-mute">{categoryLabels.followedArtists}</dt>
          <dd class="font-mono text-mono-data text-ink">
            {props.counts.followedArtists.toLocaleString("en-GB")}
          </dd>
        </div>
        <div class="flex items-baseline justify-between gap-3 border-t border-line pt-2">
          <dt class="font-medium text-ink">Total</dt>
          <dd class="text-tile-value text-[1.375rem] text-ink">
            {props.counts.tracks.toLocaleString("en-GB")}{" "}
            <span class="text-small font-normal text-mute">tracks</span>
          </dd>
        </div>
      </dl>
    </section>
  );
}

/** What the target will write, beside step 3. */
export function WriteRail(props: { target: ServiceId | null }) {
  return (
    <section class="rounded-tile bg-surface p-pad" aria-labelledby="transfer-write">
      <h2 id="transfer-write" class="text-card-title font-semibold text-ink">
        What we write
      </h2>
      <ul class="mt-3 space-y-2 text-small text-mute">
        <li>Playlists, with tracks in their original order</li>
        <li>Liked songs, saved albums and followed artists where the service supports them</li>
        <li>Nothing else. Your profile isn't changed.</li>
      </ul>
      <Show when={props.target}>
        {(service) => (
          <p class="mt-4 border-t border-line pt-3 text-small text-mute">
            Writing into {serviceLabel(service())}.
          </p>
        )}
      </Show>
    </section>
  );
}

/** The final summary beside step 4. */
export function ReadyRail(props: {
  sourceName: string;
  targetName: string;
  counts: SelectionCounts;
  minutes: number;
}) {
  return (
    <section class="rounded-tile bg-surface p-pad" aria-labelledby="transfer-ready">
      <h2 id="transfer-ready" class="text-card-title font-semibold text-ink">
        Ready to start
      </h2>
      <dl class="mt-3 space-y-2 text-small">
        <div class="flex items-baseline justify-between gap-3">
          <dt class="text-mute">From</dt>
          <dd class="text-ink">{props.sourceName}</dd>
        </div>
        <div class="flex items-baseline justify-between gap-3">
          <dt class="text-mute">To</dt>
          <dd class="text-ink">{props.targetName}</dd>
        </div>
        <div class="flex items-baseline justify-between gap-3">
          <dt class="text-mute">Playlists</dt>
          <dd class="font-mono text-mono-data text-ink">{props.counts.playlistsSelected}</dd>
        </div>
        <div class="flex items-baseline justify-between gap-3">
          <dt class="text-mute">Tracks</dt>
          <dd class="font-mono text-mono-data text-ink">
            {props.counts.tracks.toLocaleString("en-GB")}
          </dd>
        </div>
        <div class="flex items-baseline justify-between gap-3">
          <dt class="text-mute">Estimated time</dt>
          <dd class="text-ink">about {props.minutes} min</dd>
        </div>
      </dl>
      <p class="mt-3 border-t border-line pt-3 text-small text-mute">
        You can close this tab. The transfer keeps running, and the results
        appear in Library.
      </p>
    </section>
  );
}

/** The "some items may not travel" note beside step 2. */
export function TravelNote() {
  return (
    <section class="rounded-tile bg-surface p-pad">
      <h2 class="text-card-title font-semibold text-ink">Some items may not transfer</h2>
      <p class="mt-2 text-small text-mute">
        Not every service supports saved albums and followed artists. We flag
        anything that can't be written before you start.
      </p>
    </section>
  );
}
