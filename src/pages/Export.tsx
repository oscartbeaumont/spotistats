import JSZip from "jszip";
import { Checkbox, CheckboxIndicator } from "@ui-sdk/solid/checkbox";
import { Progress, ProgressIndicator, ProgressTrack } from "@ui-sdk/solid/progress";
import { createMemo, createSignal, For, isPending, latest, Loading, Show } from "solid-js";

import {
  downloadBlob,
  missingPlaylistsReport,
  playlistArchiveName,
} from "~/lib/download";
import { CoverImage } from "~/components/CoverImage";
import { LoadFailure } from "~/components/LoadFailure";
import { PageHeader } from "~/components/PageHeader";
import { buildPlaylistCsv } from "~/lib/playlistExport";
import { createShortcut } from "~/lib/shortcut";
import { capture, captureError, isSessionExpiredError } from "~/client/analytics";
import { authStore } from "~/client/storage";
import {
  activeExportCount,
  exportJobId,
  exportJobs,
  guardBackupUnload,
  startPlaylistExports,
  type ExportJob,
} from "~/client/exportStore";
import {
  getPlaylists,
  isLikedSongs,
  isRateLimitedError,
  runSpotify,
  type Playlist,
  spotifyFailureMessage,
} from "~/client/spotify";
import { Alert } from "~/ui/Alert";
import { Button } from "~/ui/Button";

/** The progress line under an export job. */
function exportStatusLabel(job: ExportJob): string {
  switch (job.status) {
    case "queued":
      return "Queued_";
    case "running":
      return `Exporting ${Math.round(job.progress * 100)}%`;
    case "done":
      return "Downloaded";
    case "error":
      return `Failed: ${job.error ?? "unknown error"}`;
  }
}

/** A playlist the backup could not include, and why. */
interface BackupFailure {
  readonly playlist: Playlist;
  readonly message: string;
}

/**
 * Adds each exportable playlist to the archive, reporting progress.
 *
 * A failed playlist must not sink the whole backup, so the failures travel
 * back to the caller: it can still hand over the playlists that worked while
 * naming the ones that did not.
 */
async function archivePlaylists(
  zip: JSZip,
  playlists: ReadonlyArray<Playlist>,
  share: number,
  handlers: { readonly onProgress: (value: number) => void },
): Promise<{ playlistCount: number; failures: BackupFailure[] }> {
  let playlistCount = 0;

  const exportable = playlists.filter(
    (playlist) => isLikedSongs(playlist) || Boolean(playlist.id),
  );
  const failures: BackupFailure[] = [];

  for (const [index, playlist] of exportable.entries()) {
    // The Liked Songs entry is synthesised client-side without an id, so
    // `buildPlaylistCsv` reaches it via the liked-tracks endpoint; other
    // id-less entries are malformed and skipped.
    const base = index * share;

    try {
      const { csv } = await buildPlaylistCsv(playlist, (fraction) =>
        handlers.onProgress(base + fraction * share),
      );

      zip.file(
        playlistArchiveName(playlist.name, (name) => zip.file(name) !== null),
        csv,
      );
      playlistCount += 1;
    } catch (error) {
      console.error("Spotify export failed", error);
      failures.push({ playlist, message: spotifyFailureMessage(error) });
    }
  }

  return { playlistCount, failures };
}

/** One playlist row: selection, export trigger and live job progress. */
function PlaylistRow(props: {
  playlist: Playlist;
  index: number;
  focused: boolean;
  selected: boolean;
  backingUp: boolean;
  job: ExportJob | undefined;
  onFocus: () => void;
  onToggle: () => void;
  onExport: () => void;
}) {
  return (
    <div
      id={`playlist-${props.index}`}
      class={`flex w-full items-center gap-4 border-b-[3px] border-[var(--ink)] py-3 transition ${
        props.focused ? "bg-[var(--ink)] pl-2 text-[var(--paper)]" : ""
      }`}
    >
      <Checkbox
        checked={props.selected}
        aria-label={`Select ${props.playlist.name}`}
        onCheckedChange={props.onToggle}
      >
        <CheckboxIndicator />
      </Checkbox>
      <button
        id={`playlist-${props.index}-open`}
        type="button"
        data-shortcut-row
        onFocus={props.onFocus}
        onClick={props.onExport}
        disabled={props.backingUp}
        class="flex min-w-0 flex-1 items-center gap-4 text-left outline-none focus-visible:outline-[3px] focus-visible:outline-[var(--green)] focus-visible:outline-offset-[-3px] disabled:opacity-60"
      >
        <CoverImage
          src={props.playlist.images?.[0]?.url}
          alt={props.playlist.name}
          class="h-10 w-10 shrink-0 border-2 border-current object-cover"
        />
        <div class="min-w-0 flex-1">
          <p class="truncate text-sm font-black uppercase tracking-tight">
            {props.playlist.name}
          </p>
          <p class="mt-0.5 truncate text-xs opacity-70">
            {props.playlist.owner?.display_name}
          </p>
          <Show when={props.job}>
            {(value) => (
              <div class="mt-2">
                <Progress
                  aria-label={`${props.playlist.name}: ${exportStatusLabel(value())}`}
                  class={value().status === "error" ? "progress-error" : undefined}
                  value={Math.round(value().progress * 100)}
                >
                  <ProgressTrack>
                    <ProgressIndicator />
                  </ProgressTrack>
                </Progress>
                <p class="meta mt-1 text-[0.6rem]">
                  {exportStatusLabel(value())}
                </p>
              </div>
            )}
          </Show>
        </div>
      </button>
      <div class="flex shrink-0 gap-2">
        {props.playlist.collaborative && (
          <span class="text-[0.65rem] font-bold uppercase tracking-widest opacity-70">
            Collab
          </span>
        )}
        {!props.playlist.public && !props.playlist.collaborative && (
          <span class="text-[0.65rem] font-bold uppercase tracking-widest opacity-70">
            Private
          </span>
        )}
        <span class="text-[0.65rem] font-bold uppercase tracking-widest text-[var(--green)]">
          ↓ CSV
        </span>
      </div>
    </div>
  );
}

/** The page actions: export the selection, or back up the whole library. */
function ExportHeader(props: {
  selectedCount: number;
  backingUp: boolean;
  backupDisabled: boolean;
  onExportSelected: () => void;
  onBackupAll: () => void;
}) {
  return (
    <PageHeader
      title="Export Data"
      actions={
        <>
          <Show when={props.selectedCount > 0}>
            <Button
              variant="primary"
              onClick={props.onExportSelected}
              disabled={props.backingUp}
            >
              Export selected ({props.selectedCount})
            </Button>
          </Show>
          <Button onClick={props.onBackupAll} disabled={props.backupDisabled}>
            Backup all <span class="text-[0.6rem] opacity-60">B</span> →
          </Button>
        </>
      }
      hints={
        <>
          <span>J/↓ Next</span>
          <span>K/↑ Previous</span>
          <span>Enter Export</span>
          <span>Space Select</span>
          <span>E Export Selected</span>
          <span>B Backup All</span>
        </>
      }
    />
  );
}

/** Why a backup was incomplete, and the retry for the playlists it skipped. */
function BackupWarning(props: {
  failures: readonly BackupFailure[];
  downloaded: boolean;
  onExportMissing: () => void;
}) {
  return (
    <Alert
      tone="danger"
      title={
        props.downloaded
          ? `Backup downloaded without ${props.failures.length} playlist${
              props.failures.length === 1 ? "" : "s"
            }`
          : "Backup failed: no playlists could be exported"
      }
      class="mb-6"
    >
      <ul class="space-y-1">
        <For each={props.failures}>
          {(failure) => (
            <li>
              <span class="font-bold">{failure.playlist.name}</span> —{" "}
              {failure.message}
            </li>
          )}
        </For>
      </ul>
      <Show when={props.downloaded}>
        <Button
          variant="outline"
          class="btn-sm justify-self-start"
          onClick={props.onExportMissing}
        >
          Export missing as CSV
        </Button>
      </Show>
    </Alert>
  );
}

/** The backup progress bar, its partial-failure warning and fatal failures. */
function ExportNotices(props: {
  backingUp: boolean;
  progress: number;
  error: string | null;
  backupFailures: readonly BackupFailure[];
  backupDownloaded: boolean;
  onExportMissing: () => void;
}) {
  return (
    <>
      <Show when={props.backingUp}>
        <Progress
          aria-label="Backup progress"
          class="mb-6"
          value={Math.round(props.progress * 100)}
        >
          <ProgressTrack>
            <ProgressIndicator />
          </ProgressTrack>
        </Progress>
      </Show>
      <Show when={props.backupFailures.length > 0}>
        <BackupWarning
          failures={props.backupFailures}
          downloaded={props.backupDownloaded}
          onExportMissing={props.onExportMissing}
        />
      </Show>
      <Show when={props.error}>
        {(error) => (
          <Alert tone="danger" title="Export failed" class="mb-6">
            {error()}
          </Alert>
        )}
      </Show>
    </>
  );
}

/** The export job for a playlist, when one exists. */
const jobFor = (playlist: Playlist): ExportJob | undefined =>
  exportJobs().find((job) => job.id === exportJobId(playlist));

export default function ExportPage() {
  const [backupProgress, setBackupProgress] = createSignal(0);
  const [backingUp, setBackingUp] = createSignal(false);
  const [exportError, setExportError] = createSignal<string | null>(null);
  const [backupFailures, setBackupFailures] = createSignal<readonly BackupFailure[]>([]);
  const [backupDownloaded, setBackupDownloaded] = createSignal(false);
  const [focusedIndex, setFocusedIndex] = createSignal(0);
  const [selected, setSelected] = createSignal<ReadonlySet<string>>(new Set());

  // Bumped by the retry button to re-run the first load.
  const [attempt, setAttempt] = createSignal(0);
  const [loadError, setLoadError] = createSignal<{
    message: string;
    rateLimited: boolean;
  } | null>(null);

  const playlists = createMemo(async () => {
    // A retry bumps `attempt`, which re-runs this memo's fetch.
    attempt();

    try {
      const value = await runSpotify(getPlaylists());

      setLoadError(null);

      return value;
    } catch (error) {
      // A failed playlist list belongs to this page, not to the whole app: a
      // rate limit in particular is worth waiting out. Catch it here so the
      // page offers a retry instead of the system-error boundary taking the
      // route. A session that expired is different: the boundary has a page
      // that signs the user out and reconnects, so let it through.
      if (isSessionExpiredError(error)) throw error;
      const rateLimited = isRateLimitedError(error);

      if (rateLimited) {
        capture("spotify_rate_limited", { surface: "export" });
      } else {
        captureError(error);
      }

      setLoadError({
        message: spotifyFailureMessage(error),
        rateLimited,
      });

      return [];
    }
  });
  /**
   * The list as rendered: the last settled answer, so a retry keeps the rows
   * it already has. The first load has no answer, so this suspends to the
   * app's <Loading> boundary instead of catching the not-ready throw.
   */
  const playlistItems = (): readonly Playlist[] => latest(playlists) ?? [];

  /** Re-runs the playlist load after a failure. */
  const retryPlaylists = () => {
    setLoadError(null);
    setAttempt((value) => value + 1);
  };

  /**
   * Non-suspending read for event handlers and the progress timer, which are
   * not tracking scopes. Reads as an empty list before the first answer.
   */
  const loadedPlaylists = (): readonly Playlist[] => {
    try {
      return isPending(playlists) ? [] : (latest(playlists) ?? []);
    } catch {
      return [];
    }
  };

  const isSelected = (playlist: Playlist) => selected().has(exportJobId(playlist));

  const toggleSelected = (playlist: Playlist) => {
    const id = exportJobId(playlist);
    setSelected((current) => {
      const next = new Set<string>(current);

      if (next.has(id)) next.delete(id);
      else next.add(id);

      return next;
    });
  };

  const selectedPlaylists = () =>
    playlistItems().filter((playlist) => isSelected(playlist));

  const exportSelected = () => {
    if (backingUp()) return;
    // A handler is not a tracking scope, so the non-suspending read is safe.
    const chosen = loadedPlaylists().filter((playlist) => isSelected(playlist));

    if (chosen.length === 0) return;
    setExportError(null);
    startPlaylistExports(chosen);
    setSelected(new Set<string>());
  };

  const exportPlaylist = (playlist: Playlist) => {
    if (backingUp()) return;
    setExportError(null);
    startPlaylistExports([playlist]);
  };

  /** Retries the playlists the last backup could not include. */
  const exportMissing = () => {
    const missing = backupFailures().map((failure) => failure.playlist);

    if (missing.length === 0) return;
    setBackupFailures([]);
    setExportError(null);
    startPlaylistExports(missing);
  };

  async function backupAll() {
    const all = loadedPlaylists();

    // A failed load resolves to an empty list. Starting here with an empty
    // list downloaded a `Music.zip` that held only `user.json`. The
    // background store also runs one export at a time for rate limits, so do
    // not start a second batch on top of it.
    if (backingUp() || activeExportCount() > 0 || all.length === 0) return;
    setBackingUp(true);
    setBackupProgress(0);
    setExportError(null);
    setBackupFailures([]);
    setBackupDownloaded(false);
    guardBackupUnload(true);

    try {
      const zip = new JSZip();
      const share = 1 / Math.max(all.length, 1);

      const { playlistCount, failures } = await archivePlaylists(zip, all, share, {
        onProgress: setBackupProgress,
      });

      setBackupFailures(failures);

      // A ZIP with none of the playlists is not a backup, and downloading it
      // would suggest the export succeeded. Report the failures instead.
      if (failures.length > 0 && playlistCount === 0) return;

      if (failures.length > 0) {
        // The archive itself must say it is incomplete: by the time the user
        // opens it, the page's warning is long gone.
        zip.file(
          "MISSING.txt",
          missingPlaylistsReport(
            failures.map(({ playlist, message }) => ({
              name: playlist.name,
              reason: message,
            })),
          ),
        );
      }

      const store = authStore();
      zip.file(
        "user.json",
        JSON.stringify(store.status === "authenticated" ? store.profile : null),
      );
      downloadBlob("Music.zip", await zip.generateAsync({ type: "blob" }));
      setBackupDownloaded(true);
      capture("library_backed_up", {
        playlistCount,
        failedCount: failures.length,
      });
    } catch (error) {
      console.error("Spotify backup failed", error);
      setExportError(spotifyFailureMessage(error));
    } finally {
      setBackingUp(false);
      setBackupProgress(0);
      guardBackupUnload(false);
    }
  }

  function moveFocus(delta: number) {
    const next = Math.max(
      0,
      Math.min(focusedIndex() + delta, loadedPlaylists().length - 1),
    );

    setFocusedIndex(next);
    // Move real keyboard focus with the highlight so the next key, and
    // assistive technology, act on the row the user sees selected.
    const row = document.getElementById(`playlist-${next}-open`);

    row?.focus({ preventScroll: true });
    row?.scrollIntoView({ block: "nearest" });
  }

  createShortcut(["j"], () => moveFocus(1));
  createShortcut(["k"], () => moveFocus(-1));
  createShortcut(["ArrowDown"], () => moveFocus(1));
  createShortcut(["ArrowUp"], () => moveFocus(-1));
  createShortcut(["Enter"], () => {
    const focused = loadedPlaylists()[focusedIndex()];

    if (focused) exportPlaylist(focused);
  });
  createShortcut([" "], () => {
    const focused = loadedPlaylists()[focusedIndex()];

    if (focused) toggleSelected(focused);
  });
  createShortcut(["b"], () => void backupAll());
  createShortcut(["e"], exportSelected);

  return (
    <main class="page app-main">
      {/* The header's counts and the rows both come from the playlist list, so
          one boundary covers the page until its first answer arrives. */}
      <Loading fallback={<p class="meta">Loading_</p>}>
        <ExportHeader
          selectedCount={selectedPlaylists().length}
          backingUp={backingUp()}
          backupDisabled={
            backingUp() ||
            activeExportCount() > 0 ||
            playlistItems().length === 0
          }
          onExportSelected={() => void exportSelected()}
          onBackupAll={() => void backupAll()}
        />
        <ExportNotices
          backingUp={backingUp()}
          progress={backupProgress()}
          error={exportError()}
          backupFailures={backupFailures()}
          backupDownloaded={backupDownloaded()}
          onExportMissing={exportMissing}
        />
        <Show
          when={loadError()}
          fallback={
            <For each={playlistItems()}>
              {(playlist, index) => (
                <PlaylistRow
                  playlist={playlist}
                  index={index()}
                  focused={focusedIndex() === index()}
                  selected={isSelected(playlist)}
                  backingUp={backingUp()}
                  job={jobFor(playlist)}
                  onFocus={() => setFocusedIndex(index())}
                  onToggle={() => toggleSelected(playlist)}
                  onExport={() => exportPlaylist(playlist)}
                />
              )}
            </For>
          }
        >
          {(failure) => (
            <LoadFailure
              message={failure().message}
              rateLimited={failure().rateLimited}
              onRetry={retryPlaylists}
            />
          )}
        </Show>
      </Loading>
    </main>
  );
}
