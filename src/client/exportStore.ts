import { Option, Schema } from "effect";
import { createSignal } from "solid-js";

import { capture } from "~/client/analytics";
import { downloadTextFile, playlistArchiveName } from "~/lib/download";
import { buildPlaylistCsv } from "~/lib/playlistExport";
import { isLikedSongs, type Playlist, spotifyFailureMessage } from "./spotify";

/**
 * Background playlist exports.
 *
 * The state lives at module scope, not in the Export page, so a download keeps
 * running while the user navigates and its progress stays visible. Exports run
 * one at a time to stay within Spotify's rate limits.
 *
 * The work queue is a plain array, not the signal: a signal write is not
 * readable again until the next flush, so control flow must not depend on it.
 */

export type ExportStatus = "queued" | "running" | "done" | "error";

export interface ExportJob {
  readonly id: string;
  readonly name: string;
  readonly status: ExportStatus;
  readonly progress: number;
  readonly error: string | null;
}

export const isExportActive = (job: ExportJob) =>
  job.status === "queued" || job.status === "running";

export const activeExportsStorageKey = "spotistats:activeExports";

/** What the panel says about a job a reload cut short. */
export const interruptedExportMessage =
  "Interrupted by a page reload — export again";

/** The slice of sessionStorage this module needs, so tests can stand in. */
type ExportStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

/**
 * The browser's sessionStorage, when it has one.
 *
 * Server rendering has no window, and private modes can deny storage access;
 * a missing store only costs the reload note, so it must not throw.
 */
function exportStorage(): ExportStorage | null {
  try {
    return typeof window === "undefined" ? null : window.sessionStorage;
  } catch {
    return null;
  }
}

const StoredExports = Schema.Array(
  Schema.Struct({ id: Schema.String, name: Schema.String }),
);

/** The part of each in-flight job that a reload needs to report it. */
const storedJobs = (jobs: readonly ExportJob[]) =>
  jobs.flatMap((job) =>
    isExportActive(job) ? [{ id: job.id, name: job.name }] : [],
  );

/**
 * Records the jobs a reload would erase.
 *
 * Progress is left out: it changes on every page of tracks, and only the names
 * and ids are needed to explain what was lost.
 */
export function persistActiveExports(
  jobs: readonly ExportJob[],
  storage: ExportStorage | null = exportStorage(),
) {
  if (!storage) return;

  const active = storedJobs(jobs);

  try {
    if (active.length === 0) storage.removeItem(activeExportsStorageKey);
    else storage.setItem(activeExportsStorageKey, JSON.stringify(active));
  } catch {
    // A full or disabled store must not break the export itself.
  }
}

/**
 * Reads and clears the jobs a previous page load interrupted.
 *
 * They come back as failed jobs so the panel explains why nothing downloaded
 * instead of the queue quietly disappearing.
 */
export function readInterruptedExports(
  storage: ExportStorage | null = exportStorage(),
): ExportJob[] {
  if (!storage) return [];

  let raw: string | null;

  try {
    raw = storage.getItem(activeExportsStorageKey);
    storage.removeItem(activeExportsStorageKey);
  } catch {
    return [];
  }

  if (!raw) return [];

  try {
    const stored = Option.getOrElse(
      Schema.decodeUnknownOption(StoredExports)(JSON.parse(raw)),
      () => [],
    );

    return stored.map(({ id, name }) => ({
      id,
      name,
      status: "error" as const,
      progress: 0,
      error: interruptedExportMessage,
    }));
  } catch {
    return [];
  }
}

const [exportJobs, setExportJobs] = createSignal<readonly ExportJob[]>([]);

export { exportJobs };

export const activeExportCount = () => exportJobs().filter(isExportActive).length;

/** Only the synthetic library entry has no id, so the name disambiguates it. */
export const exportJobId = (playlist: Playlist) =>
  playlist.id ?? `liked:${playlist.name}`;

/**
 * The side effects an export performs.
 *
 * Injected so the queue can be exercised with faithful doubles without
 * replacing the modules that own the CSV build and the download.
 */
export interface ExportDependencies {
  buildPlaylistCsv: typeof buildPlaylistCsv;
  downloadTextFile: typeof downloadTextFile;
  playlistArchiveName: typeof playlistArchiveName;
}

const realDependencies: ExportDependencies = {
  buildPlaylistCsv,
  downloadTextFile,
  playlistArchiveName,
};

/**
 * The file name each playlist's download last used, for this session.
 *
 * Two playlist names can sanitise to the same file name ("A/B" and "A:B" both
 * become "A_B"), and browsers would then treat the second download as a
 * duplicate of the first. Remembering the name per playlist keeps a re-export
 * of the same playlist stable while a different playlist takes the next
 * suffix.
 */
const usedFileNames = new Map<string, string>();

const queue: string[] = [];

const pending = new Map<string, Playlist>();

let jobsActive = false;
let backupActive = false;

/** The browser supplies its own wording; only the presence of this matters. */
const warnBeforeUnload = (event: BeforeUnloadEvent) => {
  event.preventDefault();
  event.returnValue = "";
};

const syncUnloadGuard = () => {
  if (typeof window === "undefined") return;

  if (jobsActive || backupActive) {
    window.addEventListener("beforeunload", warnBeforeUnload);
  } else {
    window.removeEventListener("beforeunload", warnBeforeUnload);
  }
};

/**
 * Keeps the reload warning up while Backup All runs.
 *
 * Backup All is page state rather than a job, so the page reports when it
 * starts and stops. Sharing the guard keeps one source from removing the
 * warning the other still needs.
 */
export function guardBackupUnload(active: boolean) {
  backupActive = active;
  syncUnloadGuard();
}

let storedActiveExports = "";

/**
 * Applies a change to the panel and keeps the reload guard and stored jobs in
 * step.
 *
 * Progress patches fire constantly, so these side effects wait for the set of
 * active jobs to actually change.
 */
const updateExportJobs = (
  update: (jobs: readonly ExportJob[]) => readonly ExportJob[],
) => {
  setExportJobs((jobs) => {
    const next = update(jobs);
    const signature = JSON.stringify(storedJobs(next));

    if (signature !== storedActiveExports) {
      storedActiveExports = signature;
      persistActiveExports(next);
      jobsActive = signature !== "";
      syncUnloadGuard();
    }

    return next;
  });
};

/** Surfaces the jobs a reload interrupted, once, on the next page load. */
export function restoreInterruptedExports(
  storage: ExportStorage | null = exportStorage(),
) {
  const interrupted = readInterruptedExports(storage);

  if (interrupted.length === 0) return;
  updateExportJobs((jobs) => {
    // A job restarted in this load already owns its row.
    const known = new Set(jobs.map((job) => job.id));

    return [...jobs, ...interrupted.filter((lost) => !known.has(lost.id))];
  });
}

const patchExportJob = (id: string, patch: Partial<ExportJob>) =>
  updateExportJobs((jobs) =>
    jobs.map((job) => (job.id === id ? { ...job, ...patch } : job)),
  );

/**
 * Queues an export for each playlist that is not already queued or running.
 * Returns immediately; the jobs run in the background.
 */
export function startPlaylistExports(
  playlists: readonly Playlist[],
  dependencies: ExportDependencies = realDependencies,
) {
  const known = new Set([
    ...exportJobs().filter(isExportActive).map((job) => job.id),
    ...queue,
  ]);

  const fresh = playlists.filter((playlist) => {
    const id = exportJobId(playlist);

    if (known.has(id)) return false;

    known.add(id);

    return true;
  });

  fresh.forEach((playlist) => {
    const id = exportJobId(playlist);
    pending.set(id, playlist);
    queue.push(id);
  });

  if (fresh.length === 0) return;
  const freshIds = new Set(fresh.map(exportJobId));
  updateExportJobs((jobs) => [
    // Re-exporting a finished playlist replaces its old row instead of
    // stacking a second job under the same id.
    ...jobs.filter((job) => !freshIds.has(job.id)),
    ...fresh.map((playlist) => ({
      id: exportJobId(playlist),
      name: playlist.name,
      status: "queued" as const,
      progress: 0,
      error: null,
    })),
  ]);
  void drainQueue(dependencies);
}

/** Drops the finished jobs from the panel; running jobs are kept. */
export function clearFinishedExports() {
  updateExportJobs((jobs) => jobs.filter(isExportActive));
}

const drainQueue = (() => {
  let draining = false;

  return async (dependencies: ExportDependencies) => {
    if (draining) return;
    draining = true;

    try {
      for (;;) {
        const id = queue.shift();

        if (id === undefined) break;
        const playlist = pending.get(id);

        if (!playlist) {
          patchExportJob(id, {
            status: "error",
            error: "This playlist is no longer available.",
          });
          continue;
        }

        patchExportJob(id, { status: "running", progress: 0 });

        try {
          const { csv, trackCount } = await dependencies.buildPlaylistCsv(playlist, (fraction) =>
            patchExportJob(id, { progress: fraction }),
          );

          const fileName = dependencies.playlistArchiveName(
            playlist.name,
            (name) => usedFileNames.has(name) && usedFileNames.get(name) !== id,
          );

          usedFileNames.set(fileName, id);
          dependencies.downloadTextFile(fileName, csv);
          capture("playlist_exported", {
            kind: isLikedSongs(playlist) ? "liked_songs" : "playlist",
            trackCount,
          });
          patchExportJob(id, { status: "done", progress: 1 });
        } catch (error) {
          console.error("Spotify export failed", error);
          patchExportJob(id, { status: "error", error: spotifyFailureMessage(error) });
        } finally {
          pending.delete(id);
        }
      }
    } finally {
      draining = false;
    }
  };
})();
