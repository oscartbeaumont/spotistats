import { createEffect, createSignal, For, onCleanup, Show } from "solid-js";
import type { JSX } from "@solidjs/web";

import type { CsvMapping, ImportKind } from "~/api/imports";
import { apiFailureMessage } from "~/client/api";
import {
  detectImport,
  runImport,
  type ImportRunEvent,
} from "~/client/imports/run";
import {
  csvMappingComplete,
  formatBytes,
  guessCsvMapping,
} from "~/lib/library";
import { Alert } from "~/ui/Alert";
import { Button } from "~/ui/Button";
import { Dialog, DialogContent } from "~/ui/Dialog";
import { ProgressBar } from "~/ui/ProgressBar";
import { Skeleton } from "~/ui/Skeleton";

/** One picker per row; the last row detects its format instead of fixing one. */
type RowId = "spotify-extended" | "apple-activity" | "youtube-takeout" | "file";

interface ImportSource {
  readonly id: RowId;
  /** The format this row always imports, or `detect` for the last row. */
  readonly kind: ImportKind | "detect";
  readonly title: string;
  readonly description: string;
  /** The provider's privacy or export page, where the file comes from. */
  readonly howTo: { readonly href: string; readonly label: string } | null;
  readonly accept: string;
  readonly actionable: string;
}

const sources: readonly ImportSource[] = [
  {
    id: "spotify-extended",
    kind: "spotify-extended",
    title: "Spotify extended history",
    description: "From Spotify's privacy page · choose the zip or one JSON file",
    howTo: {
      href: "https://www.spotify.com/account/privacy/",
      label: "How to get your Spotify history",
    },
    accept: ".json,.zip",
    actionable: "Choose file",
  },
  {
    id: "apple-activity",
    kind: "apple-activity",
    title: "Apple Music activity",
    description: "From privacy.apple.com · choose Apple Music Play Activity.csv",
    howTo: {
      href: "https://privacy.apple.com/",
      label: "How to get your Apple Music activity",
    },
    accept: ".csv",
    actionable: "Choose file",
  },
  {
    id: "youtube-takeout",
    kind: "youtube-takeout",
    title: "YouTube Takeout",
    description: "Takeout → YouTube and YouTube Music → watch history",
    howTo: {
      href: "https://takeout.google.com/",
      label: "How to get your YouTube history",
    },
    accept: ".json",
    actionable: "Choose file",
  },
  {
    id: "file",
    kind: "detect",
    title: "A CSV or JSON file",
    description:
      "A CSV or a Spotistats archive. For a CSV, you'll match its columns next.",
    howTo: null,
    accept: ".csv,.json,.gz,.json.gz",
    actionable: "Map columns",
  },
];

type RowState =
  | { readonly status: "idle" }
  | { readonly status: "detecting" }
  | {
      readonly status: "running";
      readonly bytesRead: number;
      readonly bytesTotal: number;
      readonly plays: number;
    }
  | { readonly status: "done"; readonly message: string }
  | { readonly status: "failed"; readonly message: string };

const idle: RowState = { status: "idle" };

const emptyStates = (): Record<RowId, RowState> => ({
  "spotify-extended": idle,
  "apple-activity": idle,
  "youtube-takeout": idle,
  file: idle,
});

interface PendingCsv {
  readonly row: RowId;
  readonly file: File;
  readonly headers: readonly string[];
}

/** "1 play", "5 plays": the import result reads properly for a single file. */
const playsLabel = (value: number): string =>
  `${value.toLocaleString("en-US")} ${value === 1 ? "play" : "plays"}`;

const duplicatesLabel = (value: number): string =>
  `${value.toLocaleString("en-US")} ${value === 1 ? "duplicate" : "duplicates"}`;

/** The mapping as the dialog edits it: empty strings mean "not chosen yet". */
interface MappingDraft {
  readonly title: string;
  readonly artist: string;
  readonly album: string;
  readonly playedAt: string;
  readonly msPlayed: string;
  readonly service: NonNullable<CsvMapping["service"]>;
}

/** The design's text action: a button, so it keep its 44px touch target. */
function TextButton(props: {
  class?: string;
  disabled?: boolean;
  onClick: () => void;
  children: JSX.Element;
}) {
  return (
    <button
      type="button"
      disabled={props.disabled}
      onClick={() => props.onClick()}
      class={`inline-flex min-h-11 items-center rounded-control px-2 text-small font-semibold text-cobalt hover:bg-cobalt/5 disabled:cursor-not-allowed disabled:opacity-45 ${props.class ?? ""}`}
    >
      {props.children}
    </button>
  );
}

const DocumentIcon = () => (
  <svg
    class="size-5"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    stroke-width="1.8"
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
  >
    <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" />
    <path d="M14 3v5h5" />
    <path d="M9 13h6M9 17h4" />
  </svg>
);

/**
 * The four history sources, each with its own picker. It renders inside the
 * Library's import dialog, which keeps it mounted once opened so closing the
 * dialog never stops a file that is still being read.
 *
 * Detection happens before the job exists, so an Apple export with columns
 * this build does not know is refused in place, with the headers it did find,
 * rather than becoming a job that fails a minute later. A generic CSV goes
 * through the column mapping first. Progress comes from the parser, which is
 * the only thing that knows how far through the file it is.
 */
export function ImportPanel(props: {
  onJobsChanged: () => void;
  /** Tells the Library entry row that a file is still being read. */
  onRunningChange?: (running: boolean) => void;
}) {
  const [states, setStates] = createSignal<Record<RowId, RowState>>(
    emptyStates(),
  );
  const [pending, setPending] = createSignal<PendingCsv | null>(null);
  const controllers = new Map<RowId, AbortController>();

  // A file read keeps parsing after the card unmounts unless it is stopped;
  // its worker would go on posting batches for a page nobody is on.
  onCleanup(() => {
    for (const controller of controllers.values()) controller.abort();

    controllers.clear();
  });

  const stateOf = (row: RowId): RowState => states()[row];

  const setState = (row: RowId, next: RowState) =>
    setStates((current) => ({ ...current, [row]: next }));

  const anyRunning = () =>
    Object.values(states()).some((state) => state.status === "running");

  createEffect(
    () => anyRunning(),
    (running) => {
      props.onRunningChange?.(running);
    },
  );

  const run = async (
    row: RowId,
    file: File,
    kind: ImportKind,
    mapping?: CsvMapping,
  ) => {
    const controller = new AbortController();

    controllers.set(row, controller);
    setState(row, {
      status: "running",
      bytesRead: 0,
      bytesTotal: file.size,
      plays: 0,
    });

    const onEvent = (event: ImportRunEvent) => {
      if (event.type === "job") {
        props.onJobsChanged();
        return;
      }

      if (event.type === "progress") {
        setState(row, {
          status: "running",
          bytesRead: event.bytesRead,
          bytesTotal: event.bytesTotal,
          plays: event.plays,
        });
        return;
      }

      if (event.type === "done") {
        setState(row, {
          status: "done",
          message:
            event.inserted === 0 && event.duplicates > 0
              ? `${playsLabel(event.duplicates)} already in your history.`
              : `Added ${playsLabel(event.inserted)} (${duplicatesLabel(event.duplicates)} skipped).`,
        });
      }
    };

    try {
      const result = await runImport({
        file,
        kind,
        mapping,
        signal: controller.signal,
        onEvent,
      });

      if (!result.ok) {
        setState(row, { status: "failed", message: result.error });
      }
    } catch (error) {
      setState(row, { status: "failed", message: apiFailureMessage(error) });
    } finally {
      controllers.delete(row);
      props.onJobsChanged();
    }
  };

  /**
   * The last row accepts a CSV or a Spotistats archive. Detection decides
   * which: a CSV needs its columns mapped, while an archive already names
   * every track and goes straight through T18's archive parser.
   */
  const choose = async (file: File, source: ImportSource) => {
    if (source.kind !== "detect") {
      void run(source.id, file, source.kind);
      return;
    }

    setState(source.id, { status: "detecting" });

    const detected = await detectImport(file);

    if (!detected.ok) {
      setState(source.id, { status: "failed", message: detected.error });
      return;
    }

    if (detected.format.kind === "csv") {
      setState(source.id, idle);
      setPending({
        row: source.id,
        file,
        headers: detected.format.headers ?? [],
      });

      return;
    }

    // An archive (or any other recognised JSON) needs no column mapping.
    setState(source.id, idle);
    void run(source.id, file, detected.format.kind);
  };

  return (
    <div class="min-w-0">
      <ul>
        <For each={sources}>
          {(source) => (
            <ImportRow
              source={source}
              state={stateOf(source.id)}
              disabled={
                anyRunning() && stateOf(source.id).status !== "running"
              }
              onChoose={(file) => void choose(file, source)}
              onCancel={() => controllers.get(source.id)?.abort()}
            />
          )}
        </For>
      </ul>

      <details class="group mt-2 rounded-control bg-paper px-3 text-small text-mute">
        <summary class="flex min-h-11 cursor-pointer list-none items-center justify-between gap-2 font-semibold text-ink [&::-webkit-details-marker]:hidden">
          How imports work
          <svg
            class="size-4 shrink-0 text-mute transition-transform group-open:rotate-180"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
            stroke-linejoin="round"
            aria-hidden="true"
          >
            <path d="m6 9 6 6 6-6" />
          </svg>
        </summary>
        <ul class="list-disc space-y-2 pb-3 ps-4">
          <li>
            The file is read in your browser and only the plays are sent, in
            batches of 2,000. The file itself isn't uploaded.
          </li>
          <li>Plays you already have are skipped, so nothing counts twice.</li>
          <li>
            You can close this dialog while a file is read. Leaving the page
            stops the import; choose the same file again to continue from the
            last saved batch.
          </li>
          <li>
            Imported plays are kept apart from your services, so deleting an
            import never touches synced plays.
          </li>
        </ul>
      </details>

      <CsvMappingDialog
        pending={pending()}
        onClose={() => setPending(null)}
        onConfirm={(row, file, mapping) => {
          setPending(null);
          void run(row, file, "csv", mapping);
        }}
      />
    </div>
  );
}

function ImportRow(props: {
  source: ImportSource;
  state: RowState;
  disabled: boolean;
  onChoose: (file: File) => void;
  onCancel: () => void;
}) {
  let input: HTMLInputElement | undefined;

  const percent = () => {
    const state = props.state;

    if (state.status !== "running" || !(state.bytesTotal > 0)) return null;

    return (state.bytesRead / state.bytesTotal) * 100;
  };

  return (
    <li class="border-b border-line py-3.5 first:pt-0 last:border-0">
      <div class="flex items-start gap-3">
        <span class="mt-0.5 inline-flex size-9 shrink-0 items-center justify-center rounded-[10px] bg-prev text-ink">
          <DocumentIcon />
        </span>

        <div class="min-w-0 flex-1">
          <p class="text-body font-semibold text-ink">{props.source.title}</p>
          <p class="text-small text-mute">
            {props.source.description}
            <Show when={props.source.howTo}>
              {(howTo) => (
                <>
                  <span aria-hidden="true"> · </span>
                  <a
                    href={howTo().href}
                    target="_blank"
                    rel="noreferrer"
                    class="text-cobalt no-underline hover:underline"
                  >
                    {howTo().label}
                  </a>
                </>
              )}
            </Show>
          </p>
        </div>

        <div class="shrink-0">
          <input
            ref={input}
            type="file"
            accept={props.source.accept}
            class="hidden"
            aria-hidden="true"
            tabindex="-1"
            onChange={(event) => {
              const file = event.currentTarget.files?.[0];

              // Clear it so choosing the same file again still fires a change.
              event.currentTarget.value = "";

              if (file !== undefined) props.onChoose(file);
            }}
          />
          <Show
            when={props.state.status === "running"}
            fallback={
              <TextButton
                disabled={props.disabled || props.state.status === "detecting"}
                onClick={() => input?.click()}
              >
                {props.state.status === "detecting"
                  ? "Reading…"
                  : props.source.actionable}
              </TextButton>
            }
          >
            <TextButton class="text-mute" onClick={props.onCancel}>
              Cancel
            </TextButton>
          </Show>
        </div>
      </div>

      <Show when={props.state.status === "running" ? props.state : null}>
        {(running) => (
          <div class="mt-2 sm:ps-12">
            <ProgressBar
              value={percent()}
              label={`${props.source.title} import progress`}
            />
            <p class="mt-1 text-small text-mute">
              <Show
                when={running().bytesTotal > 0}
                fallback={`${running().plays.toLocaleString("en-US")} plays read`}
              >
                {`${formatBytes(running().bytesRead)} of ${formatBytes(running().bytesTotal)} · ${running().plays.toLocaleString("en-US")} plays`}
              </Show>
            </p>
          </div>
        )}
      </Show>

      <Show when={props.state.status === "done" ? props.state : null}>
        {(done) => (
          <p class="mt-2 text-small text-up sm:ps-12">{done().message}</p>
        )}
      </Show>

      <Show when={props.state.status === "detecting"}>
        <Skeleton class="ms-12 mt-2 h-2 w-40" />
      </Show>

      <Show when={props.state.status === "failed" ? props.state : null}>
        {(failed) => (
          <Alert tone="danger" class="mt-3">
            <p>{failed().message}</p>
          </Alert>
        )}
      </Show>
    </li>
  );
}

/**
 * The column mapping a generic CSV needs before the parser can read a row.
 *
 * Every select offers the file's own headers, so a column with an unexpected
 * name is still reachable. Album and duration are optional; without them the
 * play is still written, just with less detail.
 */
function CsvMappingDialog(props: {
  pending: PendingCsv | null;
  onClose: () => void;
  onConfirm: (row: RowId, file: File, mapping: CsvMapping) => void;
}) {
  const [mapping, setMapping] = createSignal<MappingDraft>({
    title: "",
    artist: "",
    album: "",
    playedAt: "",
    msPlayed: "",
    service: "spotify",
  });

  // Re-guess once per chosen file. This is an effect, not part of the render,
  // so correcting a column is not undone by the next keystroke.
  createEffect(
    () => props.pending,
    (pending) => {
      if (pending === null) return;

      const guess = guessCsvMapping(pending.headers);

      setMapping({
        title: guess.title,
        artist: guess.artist,
        album: guess.album ?? "",
        playedAt: guess.playedAt,
        msPlayed: guess.msPlayed ?? "",
        service: "spotify",
      });
    },
  );

  const headers = () => props.pending?.headers ?? [];

  const complete = () =>
    csvMappingComplete({
      title: mapping().title,
      artist: mapping().artist,
      playedAt: mapping().playedAt,
    });

  const submit = () => {
    const pending = props.pending;

    if (pending === null) return;

    props.onConfirm(pending.row, pending.file, {
      title: mapping().title,
      artist: mapping().artist,
      playedAt: mapping().playedAt,
      album: mapping().album === "" ? null : mapping().album,
      msPlayed: mapping().msPlayed === "" ? null : mapping().msPlayed,
      service: mapping().service,
    });
  };

  return (
    <Dialog
      open={props.pending !== null}
      onOpenChange={(next) => {
        if (!next) props.onClose();
      }}
    >
      <DialogContent
        title="Map your CSV columns"
        description="Pick which column holds each value. We read the file in your browser."
        footer={
          <>
            <Button onClick={props.onClose}>Cancel</Button>
            <Button variant="primary" disabled={!complete()} onClick={submit}>
              Import this file
            </Button>
          </>
        }
      >
        <div class="grid gap-3 sm:grid-cols-2">
          <CsvColumn
            label="Title"
            required
            headers={headers()}
            value={mapping().title}
            onValue={(value) =>
              setMapping((current) => ({ ...current, title: value }))
            }
          />
          <CsvColumn
            label="Artist"
            required
            headers={headers()}
            value={mapping().artist}
            onValue={(value) =>
              setMapping((current) => ({ ...current, artist: value }))
            }
          />
          <CsvColumn
            label="Album"
            headers={headers()}
            value={mapping().album}
            onValue={(value) =>
              setMapping((current) => ({ ...current, album: value }))
            }
          />
          <CsvColumn
            label="Played at"
            required
            headers={headers()}
            value={mapping().playedAt}
            onValue={(value) =>
              setMapping((current) => ({ ...current, playedAt: value }))
            }
          />
          <CsvColumn
            label="Played duration (ms)"
            headers={headers()}
            value={mapping().msPlayed}
            onValue={(value) =>
              setMapping((current) => ({ ...current, msPlayed: value }))
            }
          />
          <label class="block">
            <span class="text-small font-medium text-ink">Service</span>
            <select
              aria-label="Service"
              class="mt-1 h-11 w-full rounded-control border border-line bg-surface px-3 text-body text-ink"
              value={mapping().service}
              onChange={(event) =>
                setMapping((current) => ({
                  ...current,
                  service: event.currentTarget.value as MappingDraft["service"],
                }))
              }
            >
              <For
                each={
                  [
                    ["spotify", "Spotify"],
                    ["apple-music", "Apple Music"],
                    ["youtube-music", "YouTube Music"],
                    ["lastfm", "Last.fm"],
                    ["soundcloud", "SoundCloud"],
                  ] as const
                }
              >
                {([value, label]) => <option value={value}>{label}</option>}
              </For>
            </select>
          </label>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function CsvColumn(props: {
  label: string;
  required?: boolean;
  headers: readonly string[];
  value: string;
  onValue: (value: string) => void;
}) {
  return (
    <label class="block">
      <span class="text-small font-medium text-ink">
        {props.label}
        {props.required ? "" : " (optional)"}
      </span>
      <select
        aria-label={props.label}
        class="mt-1 h-11 w-full rounded-control border border-line bg-surface px-3 text-body text-ink"
        value={props.value}
        onChange={(event) => props.onValue(event.currentTarget.value)}
      >
        <Show when={!props.required}>
          <option value="">Not in this file</option>
        </Show>
        <For each={props.headers}>
          {(header) => <option value={header}>{header}</option>}
        </For>
      </select>
    </label>
  );
}