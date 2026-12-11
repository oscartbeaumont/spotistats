import { Option, Schema } from "effect";

import type { Capabilities, ServiceId } from "~/api";
import type { ArchiveCounts } from "~/api/archive";
import {
  BackupParams,
  BackupResult,
  type BackupInclude,
} from "~/api/backups";
import {
  CreateImport,
  ImportResult,
  LastfmBackfillJob,
  type ImportKind,
} from "~/api/imports";
import type { JobRecord, JobStatus } from "~/api/jobs";
import {
  TransferParams,
  TransferResult,
  type TransferItems,
} from "~/api/transfers";
import { serviceLabel } from "~/ui/services";

/**
 * The pure half of the Library hub (T31).
 *
 * The page is a list of jobs that mean different things: a transfer names two
 * services, a backup names one and carries counts, an import names a file
 * format. Decoding the stored `params` and `result` JSON lives here so the
 * page never guesses a field and every row can be tested without a browser.
 */

const decode = <S extends Schema.ConstraintDecoder<unknown>>(
  schema: S,
  value: unknown,
): S["Type"] | null =>
  Option.getOrNull(Schema.decodeUnknownOption(schema)(value));

/** The job statuses that still change, and so are worth subscribing to. */
export function isActiveJob(status: JobStatus): boolean {
  return (
    status === "queued" ||
    status === "running" ||
    status === "needs_review" ||
    status === "writing" ||
    status === "waiting_quota"
  );
}

export const jobStatusLabels: Record<JobStatus, string> = {
  queued: "Queued",
  running: "Running",
  needs_review: "Needs review",
  writing: "Writing",
  waiting_quota: "Paused",
  succeeded: "Done",
  failed: "Failed",
  cancelled: "Cancelled",
};

export type JobTone = "run" | "review" | "wait" | "done" | "failed" | "neutral";

/** The chip tone for a status; the page maps it to tokens. */
export function jobStatusTone(status: JobStatus): JobTone {
  switch (status) {
    case "queued":
    case "running":
    case "writing":
      return "run";
    case "needs_review":
      return "review";
    case "waiting_quota":
      return "wait";
    case "succeeded":
      return "done";
    case "failed":
      return "failed";
    case "cancelled":
      return "neutral";
  }
}

const importLabels: Record<ImportKind, string> = {
  "spotify-extended": "Spotify extended history",
  "apple-activity": "Apple Music activity",
  "youtube-takeout": "YouTube Takeout",
  archive: "Spotistats archive",
  csv: "CSV",
};

const count = (value: number): string => value.toLocaleString("en-US");

/** The params a job was created with, or null when a row predates the shape. */
export function backupParams(job: JobRecord): BackupParams | null {
  return job.kind === "backup" ? decode(BackupParams, job.params) : null;
}

export function transferParams(job: JobRecord): TransferParams | null {
  return job.kind === "transfer" || job.kind === "restore"
    ? decode(TransferParams, job.params)
    : null;
}

export function importParams(job: JobRecord): CreateImport | null {
  return job.kind === "import" ? decode(CreateImport, job.params) : null;
}

export function backfillParams(job: JobRecord): LastfmBackfillJob | null {
  return job.kind === "import"
    ? decode(LastfmBackfillJob, job.params)
    : null;
}

export function backupResult(job: JobRecord): BackupResult | null {
  return decode(BackupResult, job.result);
}

export function transferResult(job: JobRecord): TransferResult | null {
  return decode(TransferResult, job.result);
}

export function importResult(job: JobRecord): ImportResult | null {
  return decode(ImportResult, job.result);
}

/** What a row is called: "Spotify → YouTube Music", "Backup · Spotify". */
export function jobTitle(job: JobRecord): string {
  switch (job.kind) {
    case "backup": {
      const params = backupParams(job);

      return params === null ? "Backup" : `Backup · ${serviceLabel(params.service)}`;
    }
    case "transfer":
    case "restore": {
      const params = transferParams(job);

      if (params === null) return job.kind === "restore" ? "Restore" : "Transfer";

      const from =
        params.source.type === "archive"
          ? "Archive"
          : serviceLabel(params.source.service);

      return `${from} → ${serviceLabel(params.target)}`;
    }
    case "import": {
      const backfill = backfillParams(job);

      if (backfill !== null) return "Last.fm backfill";

      const params = importParams(job);

      return params === null ? "Import" : `${importLabels[params.kind]} import`;
    }
    case "merge":
      return "Account merge";
    case "migrate":
      // A row from the finished cutover; the account's own list never shows
      // one, but the contract still decodes it.
      return "Migration";
  }
}

/** The noun a toast uses for a finished job: "Your backup", "Your transfer". */
export function jobNoun(job: JobRecord): string {
  switch (job.kind) {
    case "backup":
      return "Your backup";
    case "import":
      return "Your import";
    case "merge":
      return "Your account merge";
    case "restore":
      return "Your restore";
    case "transfer":
      return "Your transfer";
    case "migrate":
      return "Your migration";
  }
}

/**
 * The counts line under a row, from its result, or the live progress while it
 * runs. Null when there is nothing honest to say.
 */
export function jobDetail(job: JobRecord, now = Date.now()): string | null {
  if (job.kind === "backup") {
    const result = backupResult(job);

    if (result !== null && job.status === "succeeded") {
      const counts = summariseCounts(result.counts);
      const expiry = downloadExpiry(job);
      const left = expiry === null ? null : formatHoursLeft(expiry, now);

      return left === null ? counts : `${counts} · ${left}`;
    }
  }

  if (job.kind === "transfer" || job.kind === "restore") {
    const result = transferResult(job);

    if (result !== null && job.status === "succeeded") {
      const parts = [`${count(result.added)} added`];

      if (result.skipped > 0) parts.push(`${count(result.skipped)} skipped`);
      if (result.failed > 0) parts.push(`${count(result.failed)} failed`);

      return parts.join(" · ");
    }
  }

  if (job.kind === "import") {
    const result = importResult(job);

    if (result !== null && job.status === "succeeded") {
      if (result.inserted === 0 && result.duplicates > 0) {
        return `${count(result.duplicates)} plays already in your history`;
      }

      const parts = [`${count(result.inserted)} added`];

      if (result.duplicates > 0) {
        parts.push(`${count(result.duplicates)} duplicates skipped`);
      }

      return parts.join(" · ");
    }
  }

  const progress = job.progress?.progress ?? null;

  if (progress !== null) {
    // An import's counts are bytes; its label is the row count a person
    // understands. A backup's label counts plays. A transfer's label names the
    // playlist being written, which is too long for this column.
    if ((job.kind === "import" || job.kind === "backup") && progress.label !== undefined) {
      return progress.label;
    }

    return `${count(progress.done)} of ${count(progress.total)}`;
  }

  return job.error;
}

/** The download path for a finished backup, or null once R2 has removed it. */
export function backupDownloadHref(
  job: JobRecord,
  now = Date.now(),
): string | null {
  if (job.kind !== "backup" || job.status !== "succeeded") return null;

  const expiry = downloadExpiry(job);

  if (expiry === null || expiry <= now) return null;

  return `/api/backups/${encodeURIComponent(job.id)}/download`;
}

/** R2 deletes a backup object after one day (ARCHITECTURE §7.3). */
export function downloadExpiry(job: JobRecord): number | null {
  if (job.kind !== "backup") return null;

  const finished = job.finishedAt ?? job.updatedAt;

  return finished > 0 ? finished + 24 * 60 * 60 * 1000 : null;
}

/** "24 hours left to download", "1 hour left to download", or null when gone. */
export function formatHoursLeft(expiry: number, now: number): string | null {
  const hours = Math.ceil((expiry - now) / (60 * 60 * 1000));

  if (hours <= 0) return null;

  return hours === 1 ? "1 hour left to download" : `${hours} hours left to download`;
}

/**
 * At most two categories, because this sits in the right-hand column of a row
 * beside a status chip. Everything beyond is a "+N more".
 */
export function summariseCounts(counts: ArchiveCounts): string {
  const parts: string[] = [];

  for (const [value, one, many] of [
    [counts.playlists, "playlist", "playlists"],
    [counts.likedTracks, "liked track", "liked tracks"],
    [counts.savedAlbums, "album", "albums"],
    [counts.followedArtists, "artist", "artists"],
    [counts.history, "play", "plays"],
  ] as const) {
    if (value > 0) {
      parts.push(`${count(value)} ${value === 1 ? one : many}`);
    }
  }

  if (parts.length === 0) return "Empty library";
  if (parts.length <= 2) return parts.join(" · ");

  return `${parts.slice(0, 2).join(" · ")} and ${parts.length - 2} more`;
}

export interface LastTransfer {
  /** A connected service, or "archive" when the run was a restore. */
  readonly from: ServiceId | "archive";
  readonly to: ServiceId;
  readonly at: number;
}

/** The newest transfer (not a restore) this account ran, for the card's chips. */
export function lastTransfer(
  jobs: readonly JobRecord[],
): LastTransfer | null {
  const transfer = jobs.find((job) => job.kind === "transfer");
  const params = transfer === undefined ? null : transferParams(transfer);

  if (transfer === undefined || params === null) return null;

  return {
    from:
      params.source.type === "archive" ? "archive" : params.source.service,
    to: params.target,
    at: transfer.createdAt,
  };
}

/** The newest Last.fm backfill, optionally limited to one connection. */
export function latestBackfill(
  jobs: readonly JobRecord[],
  identityId: string | null,
): JobRecord | null {
  let newest: JobRecord | null = null;

  for (const job of jobs) {
    const params = backfillParams(job);

    if (params === null) continue;
    if (identityId !== null && params.identityId !== identityId) continue;
    if (newest !== null && newest.createdAt >= job.createdAt) continue;

    newest = job;
  }

  return newest;
}

const plural = (value: number, one: string, many: string): string =>
  `${count(value)} ${value === 1 ? one : many}`;

/**
 * "just now", "3 days ago", "on 4 Feb". Clock skew can make a job look newer
 * than now, which reads as "just now" rather than "in -2 minutes".
 */
export function relativeTime(at: number, now: number): string {
  const seconds = Math.floor((now - at) / 1000);

  if (!Number.isFinite(seconds) || seconds < 60) return "just now";

  const minutes = Math.floor(seconds / 60);

  if (minutes < 60) return `${plural(minutes, "minute", "minutes")} ago`;

  const hours = Math.floor(minutes / 60);

  if (hours < 24) return `${plural(hours, "hour", "hours")} ago`;

  const days = Math.floor(hours / 24);

  if (days < 7) return `${plural(days, "day", "days")} ago`;

  const date = new Date(at);

  return `on ${date.getDate()} ${date.toLocaleString("en-US", { month: "short" })}`;
}

/** The export file name from the day it was made. */
export function exportFilename(kind: "json" | "csv", now: number): string {
  const day = new Date(now).toISOString().slice(0, 10);

  return `spotistats-plays-${day}.${kind}`;
}

/**
 * A first guess at a generic CSV's columns.
 *
 * The person confirms or corrects every choice, so a wrong guess is one click
 * away from right; the point is only to save them finding the obvious ones.
 */
export interface CsvMappingGuess {
  readonly title: string;
  readonly artist: string;
  readonly album: string | null;
  readonly playedAt: string;
  readonly msPlayed: string | null;
}

const findHeader = (
  headers: readonly string[],
  pattern: RegExp,
): string | null =>
  headers.find((header) => pattern.test(header.trim())) ?? null;

export function guessCsvMapping(headers: readonly string[]): CsvMappingGuess {
  return {
    title:
      findHeader(headers, /^(title|track|track name|song|song name|name)$/i) ??
      headers[0] ??
      "",
    artist:
      findHeader(
        headers,
        /^(artist|artists|artist name|album artist|band)$/i,
      ) ?? "",
    album: findHeader(headers, /^(album|album name)$/i),
    playedAt:
      findHeader(
        headers,
        /^(played at|played_at|playedat|date|timestamp|time|start time|event start timestamp)$/i,
      ) ?? "",
    msPlayed: findHeader(
      headers,
      /^(ms played|ms_played|msplayed|duration|play duration|play duration milliseconds)$/i,
    ),
  };
}

/** Whether the three required columns have been chosen. */
export function csvMappingComplete(guess: {
  readonly title: string;
  readonly artist: string;
  readonly playedAt: string;
}): boolean {
  return (
    guess.title !== "" && guess.artist !== "" && guess.playedAt !== ""
  );
}

/** A file size for the import and restore lines. */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";

  const units = ["B", "KB", "MB", "GB"] as const;
  const index = Math.min(
    Math.floor(Math.log(bytes) / Math.log(1024)),
    units.length - 1,
  );
  const value = bytes / 1024 ** index;

  return `${index === 0 || value >= 10 ? Math.round(value) : value.toFixed(1)} ${units[index]}`;
}

/** A library category a backup or restore can include. */
export type LibraryCategory =
  | "playlists"
  | "likedTracks"
  | "savedAlbums"
  | "followedArtists";

export interface CategoryOption {
  readonly key: LibraryCategory | "history";
  readonly label: string;
  readonly available: boolean;
}

const libraryCategories: ReadonlyArray<{
  readonly key: LibraryCategory;
  readonly label: string;
}> = [
  { key: "playlists", label: "Playlists" },
  { key: "likedTracks", label: "Liked songs" },
  { key: "savedAlbums", label: "Saved albums" },
  { key: "followedArtists", label: "Followed artists" },
];

/** What a service can back up: its readable categories plus history. */
export function backupCategories(
  capabilities: Capabilities | null,
): readonly CategoryOption[] {
  return [
    ...libraryCategories.map((category) => ({
      ...category,
      available:
        capabilities !== null &&
        capabilities.library[category.key] !== "none",
    })),
    // History lives in the account's own store, so a service never gates it.
    { key: "history" as const, label: "Listening history", available: true },
  ];
}

/** The default include set: everything the chosen service can read. */
export function defaultBackupInclude(
  capabilities: Capabilities | null,
): BackupInclude {
  const available = new Set(
    backupCategories(capabilities)
      .filter((category) => category.available)
      .map((category) => category.key),
  );

  return {
    playlists: available.has("playlists"),
    likedTracks: available.has("likedTracks"),
    savedAlbums: available.has("savedAlbums"),
    followedArtists: available.has("followedArtists"),
    history: true,
  };
}

/** What a restore sends a target, limited to the categories it can write. */
export function restoreItems(
  capabilities: Capabilities,
  counts: ArchiveCounts,
): TransferItems {
  const writes = (key: LibraryCategory) =>
    capabilities.library[key] === "readwrite";

  return {
    playlists: writes("playlists") && counts.playlists > 0 ? "all" : [],
    likedTracks: writes("likedTracks") && counts.likedTracks > 0,
    savedAlbums: writes("savedAlbums") && counts.savedAlbums > 0,
    followedArtists: writes("followedArtists") && counts.followedArtists > 0,
  };
}

/** Whether a restore would write anything at all. */
export function restoreItemsEmpty(items: TransferItems): boolean {
  return (
    items.playlists !== "all" &&
    items.playlists.length === 0 &&
    !items.likedTracks &&
    !items.savedAlbums &&
    !items.followedArtists
  );
}

/**
 * The archive categories a target cannot take, so the dialog can say what
 * stays behind before a job is started rather than after it silently skips.
 */
export function restoreSkipped(
  capabilities: Capabilities,
  counts: ArchiveCounts,
): readonly string[] {
  const skipped: string[] = [];

  for (const category of libraryCategories) {
    if (capabilities.library[category.key] === "readwrite") continue;

    const size =
      category.key === "playlists"
        ? counts.playlists
        : category.key === "likedTracks"
          ? counts.likedTracks
          : category.key === "savedAlbums"
            ? counts.savedAlbums
            : counts.followedArtists;

    if (size > 0) skipped.push(category.label.toLowerCase());
  }

  return skipped;
}

/** "History, playlists and liked songs": what a service connection gives you. */
export function serviceSummary(capabilities: Capabilities): string {
  const parts: string[] = [];

  if (
    capabilities.history.api !== "none" ||
    capabilities.history.fileImport
  ) {
    parts.push("history");
  }

  if (capabilities.library.playlists !== "none") parts.push("playlists");
  if (capabilities.library.likedTracks !== "none") parts.push("liked songs");
  if (capabilities.library.savedAlbums !== "none") parts.push("saved albums");
  if (capabilities.library.followedArtists !== "none") {
    parts.push("followed artists");
  }

  if (parts.length === 0) return "No library access";

  const summary = parts.join(", ");

  return summary.charAt(0).toUpperCase() + summary.slice(1);
}

/** Whether a service can receive any part of an archive at all. */
export function canReceiveLibrary(capabilities: Capabilities): boolean {
  return libraryCategories.some(
    (category) => capabilities.library[category.key] === "readwrite",
  );
}

/** "Writes playlists, liked songs": what a restore target will do. */
export function writeSummary(capabilities: Capabilities): string {
  const labels: string[] = [];

  for (const category of libraryCategories) {
    if (capabilities.library[category.key] === "readwrite") {
      labels.push(category.label.toLowerCase());
    }
  }

  return labels.length === 0
    ? "Can’t receive a library"
    : `Writes ${labels.join(", ")}`;
}
