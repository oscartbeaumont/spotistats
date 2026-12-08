import type {
  JobEvent,
  JobItemInput,
  JobItemStatus,
  JobJson,
} from "~/api/jobs";
import type {
  ReviewDecision,
  ReviewSubmission,
  TransferParams,
  TransferResult,
  TransferResultItem,
  TransferRetryPlan,
} from "~/api/transfers";

import type { MatchBucket } from "~/lib/matching";
import type {
  AlbumRef,
  ArtistRef,
  LibraryTrack,
  PlaylistRef,
  TrackRef,
} from "../services/model";

/**
 * The transfer's orchestration, independent of the Workflows platform.
 *
 * Every platform operation is injected: a step boundary, a JobHub publish, a
 * source read, the target service calls and the report write. The Workflow
 * wrapper supplies the real ones; the tests supply two fake services and a
 * cache of step results, which is how resumption and quota pauses are proven
 * without spending a day inside `cf dev`.
 *
 * D1 remains the source of truth for the job's status. This module publishes
 * progress and the final result through `io.publish`, and stops quietly when
 * the job row has been cancelled (the cancel path already wrote that outcome).
 */

/** One target item's tracks, or albums/artists, after reading the source. */
export interface SourcePlaylist {
  readonly playlist: PlaylistRef;
  readonly tracks: readonly LibraryTrack[];
}

export interface SourceLibrary {
  readonly source: string;
  readonly playlists: readonly SourcePlaylist[];
  readonly likedTracks: readonly LibraryTrack[] | null;
  readonly savedAlbums: readonly AlbumRef[] | null;
  readonly followedArtists: readonly ArtistRef[] | null;
}

export type SourceRead =
  | { readonly kind: "ok"; readonly library: SourceLibrary }
  | { readonly kind: "failed"; readonly message: string };

/** A quota pause is data, so the workflow can sleep and retry the same write. */
export type WriteResult =
  | { readonly kind: "ok" }
  | { readonly kind: "quota"; readonly resumesAtMs: number }
  | { readonly kind: "failed"; readonly message: string };

export interface CreatedPlaylist {
  readonly playlistId: string;
  readonly url: string | null;
}

export type CreateResult =
  | { readonly kind: "ok"; readonly playlist: CreatedPlaylist }
  | { readonly kind: "quota"; readonly resumesAtMs: number }
  | { readonly kind: "failed"; readonly message: string };

export type ArtistLookup =
  | { readonly kind: "ok"; readonly artist: ArtistRef | null }
  | { readonly kind: "quota"; readonly resumesAtMs: number };

/**
 * An album lookup's result. A quota pause is data rather than a missing album:
 * treating it as "no match" would silently drop the rest of the saved albums.
 */
export type AlbumLookup =
  | { readonly kind: "ok"; readonly album: AlbumRef | null }
  | { readonly kind: "quota"; readonly resumesAtMs: number };

export type MatchOutcome = {
  readonly status: MatchBucket;
  readonly best: TrackRef | null;
  readonly candidates: readonly TrackRef[];
};

export type MatchRead =
  | { readonly kind: "ok"; readonly outcome: MatchOutcome }
  | { readonly kind: "quota"; readonly resumesAtMs: number }
  | { readonly kind: "failed"; readonly message: string };

/**
 * The platform seam. The Workflow wraps `step.do` in Workflows' cache and the
 * tests replace it with a map, so a replay executes only the steps that had
 * not finished.
 */
export interface TransferStep {
  do<A>(name: string, run: () => Promise<A>): Promise<A>;
  sleep(name: string, durationMs: number): Promise<void>;
  waitForEvent<T>(
    name: string,
    options: { readonly type: string; readonly timeout?: string | number },
  ): Promise<T>;
}

export interface TransferIo {
  readonly step: TransferStep;
  readonly targetService: TrackRef["service"];
  /** Tracks per write step; from the target's `capabilities.writeBatch`. */
  readonly writeBatchSize: number;
  readonly publish: (event: JobEvent) => Promise<void>;
  readonly storeItems: (items: readonly JobItemInput[]) => Promise<void>;
  readonly readSource: () => Promise<SourceRead>;
  readonly match: (track: TrackRef) => Promise<MatchRead>;
  readonly createPlaylist: (
    name: string,
    description: string | null,
    isPublic: boolean,
  ) => Promise<CreateResult>;
  readonly addToPlaylist: (
    playlistId: string,
    tracks: readonly TrackRef[],
  ) => Promise<WriteResult>;
  readonly likeTracks: (tracks: readonly TrackRef[]) => Promise<WriteResult>;
  readonly saveAlbums: (albums: readonly AlbumRef[]) => Promise<WriteResult>;
  readonly followArtists: (
    artists: readonly ArtistRef[],
  ) => Promise<WriteResult>;
  readonly resolveAlbum: (album: AlbumRef) => Promise<AlbumLookup>;
  readonly resolveArtist: (artist: ArtistRef) => Promise<ArtistLookup>;
  /** Writes the CSV into R2; null means the report could not be stored. */
  readonly writeReport: (csv: string) => Promise<string | null>;
  readonly isCancelled: () => Promise<boolean>;
  /** Removes the source snapshots once no replay can need them. */
  readonly cleanupSnapshots: () => Promise<void>;
  readonly now: () => number;
}

export interface TransferRunInput {
  readonly accountId: string;
  readonly jobId: string;
  readonly params: TransferParams;
}

export interface TransferRunOptions {
  /** 20 item events a second is enough for the streaming list (T20 step 3). */
  readonly itemThrottleMs?: number;
}

export type TransferRunOutcome =
  | { readonly status: "succeeded"; readonly result: TransferResult }
  | { readonly status: "cancelled"; readonly result: TransferResult | null }
  | { readonly status: "failed"; readonly error: string };

const defaultItemThrottleMs = 50;
const matchBatchSize = 50;

const serviceLabels: ReadonlyMap<string, string> = new Map([
  ["spotify", "Spotify"],
  ["apple-music", "Apple Music"],
  ["youtube-music", "YouTube Music"],
  ["lastfm", "Last.fm"],
  ["soundcloud", "SoundCloud"],
]);

const serviceLabel = (service: string): string =>
  serviceLabels.get(service) ?? service;

interface PlaylistTarget {
  readonly kind: "playlist";
  readonly key: string;
  readonly name: string;
  readonly description: string | null;
  readonly isPublic: boolean;
  readonly tracks: readonly LibraryTrack[];
}

interface LikedTarget {
  readonly kind: "liked-tracks";
  readonly key: "liked-tracks";
  readonly name: "Liked songs";
  readonly tracks: readonly LibraryTrack[];
}

interface AlbumTarget {
  readonly kind: "saved-albums";
  readonly key: "saved-albums";
  readonly name: "Saved albums";
  readonly albums: readonly AlbumRef[];
}

interface ArtistTarget {
  readonly kind: "followed-artists";
  readonly key: "followed-artists";
  readonly name: "Followed artists";
  readonly artists: readonly ArtistRef[];
}

type TrackTarget = PlaylistTarget | LikedTarget;
type TargetItem = TrackTarget | AlbumTarget | ArtistTarget;

/** One track occurrence, kept so playlist order survives matching. */
interface TrackRow {
  readonly targetKey: string;
  readonly targetName: string;
  readonly order: number;
  readonly addedAt: string | null;
  readonly track: TrackRef;
  input: JobItemInput;
  status: JobItemStatus;
  chosen: TrackRef | null;
  candidates: readonly TrackRef[];
  reason: string | null;
}

const isTrackTarget = (target: TargetItem): target is TrackTarget =>
  target.kind === "playlist" || target.kind === "liked-tracks";

/** Stable within a service; the matcher has its own, richer cache key. */
const trackIdentity = (track: TrackRef): string =>
  track.id !== ""
    ? `${track.service}:${track.id}`
    : `${track.service}:${track.artists[0] ?? ""}|${track.title}|${track.durationMs ?? ""}`;

const playlistKey = (playlist: PlaylistRef): string =>
  `playlist:${playlist.id !== "" ? playlist.id : playlist.name}`;

const selectedPlaylists = (
  library: SourceLibrary,
  selection: TransferParams["items"]["playlists"],
): SourcePlaylist[] =>
  selection === "all"
    ? [...library.playlists]
    : library.playlists.filter(
        ({ playlist }) =>
          selection.includes(playlist.id) || selection.includes(playlist.name),
      );

const buildTargets = (
  library: SourceLibrary,
  params: TransferParams,
): TargetItem[] => {
  const prefix = params.playlistPrefix ?? "";
  const targets: TargetItem[] = [];

  for (const { playlist, tracks } of selectedPlaylists(
    library,
    params.items.playlists,
  )) {
    targets.push({
      kind: "playlist",
      key: playlistKey(playlist),
      name: `${prefix}${playlist.name}`.trim() || "Playlist",
      // A followed playlist has no local description worth copying: what the
      // person is making is a copy, and saying where it came from is honest.
      description: playlist.ownedByUser
        ? (playlist.description ?? null)
        : `Copied by Spotistats from ${serviceLabel(library.source)}`,
      isPublic: playlist.public ?? false,
      tracks,
    });
  }

  if (params.items.likedTracks && library.likedTracks !== null) {
    targets.push({
      kind: "liked-tracks",
      key: "liked-tracks",
      name: "Liked songs",
      tracks: library.likedTracks,
    });
  }

  if (params.items.savedAlbums && library.savedAlbums !== null) {
    targets.push({
      kind: "saved-albums",
      key: "saved-albums",
      name: "Saved albums",
      albums: library.savedAlbums,
    });
  }

  if (params.items.followedArtists && library.followedArtists !== null) {
    targets.push({
      kind: "followed-artists",
      key: "followed-artists",
      name: "Followed artists",
      artists: library.followedArtists,
    });
  }

  return targets;
};

const rowInput = (row: TrackRow): JobItemInput => row.input;

const withStatus = (
  row: TrackRow,
  status: JobItemStatus,
  chosen: TrackRef | null,
): TrackRow => {
  const input: JobItemInput = {
    ...row.input,
    status,
    chosen,
  };

  return { ...row, status, chosen, input };
};

/** Marks a row in place, so the caller's row list sees the write outcome. */
const markRow = (
  row: TrackRow,
  status: JobItemStatus,
  reason: string | null = null,
): void => {
  row.status = status;
  row.reason = reason;
  row.input = { ...row.input, status };
};

const reviewCounts = (rows: readonly TrackRow[]) => ({
  review: rows.filter((row) => row.status === "review").length,
  missing: rows.filter((row) => row.status === "missing").length,
});

/** Applies one review decision to a row, validating the candidate it names. */
const applyDecision = (
  row: TrackRow,
  decision: ReviewDecision,
): TrackRow | { readonly error: string } => {
  if ("skip" in decision) {
    return withStatus(row, "skipped", null);
  }

  if ("manual" in decision) {
    return withStatus(row, "matched", decision.manual);
  }

  const chosen = row.candidates.find(
    (candidate) => candidate.id === decision.choose,
  );

  if (chosen === undefined) {
    return {
      error: `The chosen track is not one of the candidates for ${row.track.title}.`,
    };
  }

  return withStatus(row, "matched", chosen);
};

/** The review event's payload, whichever envelope the platform hands back. */
const reviewPayload = (value: unknown): ReviewSubmission | null => {
  if (typeof value !== "object" || value === null) return null;

  if ("decisions" in value && Array.isArray(value.decisions)) {
    // SAFETY: the review endpoint validated this payload against ReviewSubmission
    // before sending it; this is the platform envelope, not user-shaped input.
    return value as ReviewSubmission;
  }

  if ("payload" in value) return reviewPayload(value.payload);

  return null;
};

/**
 * Quotes one CSV cell and neutralises a spreadsheet formula.
 *
 * Titles and playlist names come from other people's uploads, so a value such
 * as `=HYPERLINK(...)` must not execute when the report is opened. A leading
 * apostrophe is the spreadsheet convention for "this is text".
 */
export const escapeCsv = (value: string): string => {
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;

  return `"${safe.replaceAll('"', '""')}"`;
};

const buildCsv = (
  rows: readonly TrackRow[],
  results: readonly TransferResultItem[],
): string => {
  const lines = ["target,status,title,artists,album,added_at,reason"];
  const targetNames = new Map(
    results.map((item) => [item.key, item.name] as const),
  );

  for (const row of rows) {
    lines.push(
      [
        escapeCsv(targetNames.get(row.targetKey) ?? row.targetName),
        row.status,
        escapeCsv(row.track.title),
        escapeCsv(row.track.artists.join(", ")),
        escapeCsv(row.track.album ?? ""),
        escapeCsv(row.addedAt ?? ""),
        escapeCsv(row.reason ?? ""),
      ].join(","),
    );
  }

  return `${lines.join("\n")}\n`;
};

/** Runs one write step, sleeping through a quota pause before retrying it. */
const runWriteStep = async <T>(
  io: TransferIo,
  name: string,
  run: () => Promise<
    | { readonly kind: "ok"; readonly value: T }
    | { readonly kind: "quota"; readonly resumesAtMs: number }
    | { readonly kind: "failed"; readonly message: string }
  >,
): Promise<
  | { readonly kind: "ok"; readonly value: T }
  | { readonly kind: "failed"; readonly message: string }
> => {
  let attempt = 0;

  while (attempt <= 5) {
    const stepName = attempt === 0 ? name : `${name}:retry${attempt}`;
    const result = await io.step.do(stepName, run);

    if (result.kind !== "quota") return result;

    await io.publish({ type: "quota_wait", resumesAtMs: result.resumesAtMs });
    await io.step.sleep(
      `quota:${name}:${attempt}`,
      Math.max(0, result.resumesAtMs - io.now()),
    );
    attempt += 1;
  }

  return {
    kind: "failed",
    message: "The target's quota did not reset after five waits.",
  };
};

interface WriteOutcome {
  readonly added: number;
  readonly skipped: number;
  readonly failed: readonly {
    readonly track: unknown;
    readonly reason: string;
  }[];
}

const emptyOutcome = (): WriteOutcome => ({ added: 0, skipped: 0, failed: [] });

const matchFailures = (
  rows: readonly TrackRow[],
): readonly { readonly track: unknown; readonly reason: string }[] =>
  rows.flatMap((row) =>
    row.status === "failed"
      ? [
          {
            track: row.track,
            reason: row.reason ?? "The track could not be matched.",
          },
        ]
      : [],
  );

const addFailures = (
  outcome: WriteOutcome,
  rows: readonly TrackRow[],
  reason: string,
): WriteOutcome => ({
  added: outcome.added,
  skipped: outcome.skipped,
  failed: outcome.failed.concat(
    rows.map((row) => ({ track: row.track, reason })),
  ),
});

const dedupeTracks = (rows: readonly TrackRow[]) => {
  const seen = new Set<string>();
  const unique: TrackRow[] = [];
  const duplicates: TrackRow[] = [];

  for (const row of rows) {
    const chosen = row.chosen;

    if (chosen === null) continue;

    const identity = trackIdentity(chosen);

    if (seen.has(identity)) {
      duplicates.push(row);
      continue;
    }

    seen.add(identity);
    unique.push(row);
  }

  return { unique, duplicates };
};

interface PlaylistWrite {
  readonly outcome: WriteOutcome;
  readonly playlistId: string | null;
  readonly url: string | null;
}

/** Writes a playlist copy, creating it in its own cached step first. */
const writePlaylist = async (
  io: TransferIo,
  target: PlaylistTarget,
  rows: readonly TrackRow[],
): Promise<PlaylistWrite> => {
  const batchSize = Math.max(1, io.writeBatchSize);
  const candidates = rows.filter(
    (row) => row.status === "matched" && row.chosen !== null,
  );
  const { unique, duplicates } = dedupeTracks(candidates);
  const skippedRows = rows.filter(
    (row) => row.status === "skipped" || row.status === "missing",
  ).length;

  for (const row of duplicates) markRow(row, "skipped");

  let outcome: WriteOutcome = {
    added: 0,
    skipped: skippedRows + duplicates.length,
    failed: matchFailures(rows),
  };

  // Creating the copy is a step of its own: a quota pause re-enters the same
  // cached step instead of creating a second playlist, and the id must survive
  // a later batch failure so "Retry failed" can append to the copy.
  const created = await runWriteStep<{
    readonly playlistId: string;
    readonly url: string | null;
  }>(io, `write:${target.key}:create`, async () => {
    const result = await io.createPlaylist(
      target.name,
      target.description,
      target.isPublic,
    );

    return result.kind === "ok"
      ? { kind: "ok", value: result.playlist }
      : result;
  });

  if (created.kind === "failed") {
    for (const row of unique) markRow(row, "failed", created.message);

    return {
      outcome: addFailures(outcome, unique, created.message),
      playlistId: null,
      url: null,
    };
  }

  const playlistId = created.value.playlistId;
  const url = created.value.url;

  const batches: readonly (readonly TrackRow[])[] =
    unique.length === 0
      ? []
      : Array.from({ length: Math.ceil(unique.length / batchSize) }, (_, index) =>
          unique.slice(index * batchSize, (index + 1) * batchSize),
        );

  for (const [index, batch] of batches.entries()) {
    if (await io.isCancelled()) {
      return { outcome, playlistId, url };
    }

    const written = await runWriteStep<number>(
      io,
      `write:${target.key}:${index}`,
      async () => {
        const added = await io.addToPlaylist(
          playlistId,
          batch.flatMap((row) => (row.chosen === null ? [] : [row.chosen])),
        );

        return added.kind === "ok"
          ? { kind: "ok", value: batch.length }
          : added;
      },
    );

    if (written.kind === "failed") {
      const failed = unique.slice(index * batchSize);

      for (const row of failed) markRow(row, "failed", written.message);

      return {
        outcome: addFailures(outcome, failed, written.message),
        playlistId,
        url,
      };
    }

    for (const row of batch) markRow(row, "written");

    outcome = {
      added: outcome.added + written.value,
      skipped: outcome.skipped,
      failed: outcome.failed,
    };
  }

  return { outcome, playlistId, url };
};

/** Liked songs: written oldest first, and deduped because a like can repeat. */
const writeLiked = async (
  io: TransferIo,
  target: LikedTarget,
  rows: readonly TrackRow[],
): Promise<WriteOutcome> => {
  const batchSize = Math.max(1, io.writeBatchSize);
  const candidates = rows.filter(
    (row) => row.status === "matched" && row.chosen !== null,
  );
  const { unique, duplicates } = dedupeTracks(candidates);
  const skippedRows = rows.filter(
    (row) => row.status === "skipped" || row.status === "missing",
  ).length;

  for (const row of duplicates) markRow(row, "skipped");

  let outcome: WriteOutcome = {
    added: 0,
    skipped: skippedRows + duplicates.length,
    failed: matchFailures(rows),
  };

  // Liked libraries are displayed newest-first. Writing the source's oldest
  // track first makes the target's added-date order match the source.
  const ordered = [...unique].reverse();

  for (let start = 0; start < ordered.length; start += batchSize) {
    if (await io.isCancelled()) return outcome;

    const batch = ordered.slice(start, start + batchSize);
    const index = start / batchSize;
    const written = await runWriteStep<number>(
      io,
      `write:${target.key}:${index}`,
      async () => {
        const result = await io.likeTracks(
          batch.flatMap((row) => (row.chosen === null ? [] : [row.chosen])),
        );

        return result.kind === "ok"
          ? { kind: "ok", value: batch.length }
          : result;
      },
    );

    if (written.kind === "failed") {
      for (const row of batch) markRow(row, "failed", written.message);
      outcome = addFailures(outcome, batch, written.message);
    } else {
      for (const row of batch) markRow(row, "written");
      outcome = {
        added: outcome.added + written.value,
        skipped: outcome.skipped,
        failed: outcome.failed,
      };
    }
  }

  return outcome;
};

const writeAlbums = async (
  io: TransferIo,
  target: AlbumTarget,
): Promise<WriteOutcome> => {
  const batchSize = Math.max(1, io.writeBatchSize);
  let outcome = emptyOutcome();

  for (let start = 0; start < target.albums.length; start += batchSize) {
    if (await io.isCancelled()) return outcome;

    const batch = target.albums.slice(start, start + batchSize);
    const index = start / batchSize;
    const written = await runWriteStep<{
      readonly added: number;
      readonly failed: readonly {
        readonly track: unknown;
        readonly reason: string;
      }[];
    }>(io, `write:${target.key}:${index}`, async () => {
      const resolved: AlbumRef[] = [];
      const failed: {
      readonly track: JobJson;
      readonly reason: string;
    }[] = [];

      for (const album of batch) {
        const match = await io.resolveAlbum(album);

        if (match.kind === "quota") return match;
        if (match.album === null) {
          failed.push({
            track: album,
            reason: "No matching album in the target service.",
          });
        } else {
          resolved.push(match.album);
        }
      }

      if (resolved.length > 0) {
        const result = await io.saveAlbums(resolved);

        if (result.kind !== "ok") return result;
      }

      return {
        kind: "ok",
        value: { added: resolved.length, failed },
      } as const;
    });

    if (written.kind === "failed") {
      outcome = {
        added: outcome.added,
        skipped: outcome.skipped,
        failed: outcome.failed.concat(
          batch.map((album) => ({ track: album, reason: written.message })),
        ),
      };
    } else {
      outcome = {
        added: outcome.added + written.value.added,
        skipped: outcome.skipped,
        failed: outcome.failed.concat(written.value.failed),
      };
    }
  }

  return outcome;
};

const writeArtists = async (
  io: TransferIo,
  target: ArtistTarget,
): Promise<WriteOutcome> => {
  const batchSize = Math.max(1, io.writeBatchSize);
  let outcome = emptyOutcome();

  for (let start = 0; start < target.artists.length; start += batchSize) {
    if (await io.isCancelled()) return outcome;

    const batch = target.artists.slice(start, start + batchSize);
    const index = start / batchSize;
    const written = await runWriteStep<{
      readonly added: number;
      readonly failed: readonly {
        readonly track: unknown;
        readonly reason: string;
      }[];
    }>(io, `write:${target.key}:${index}`, async () => {
      const resolved: ArtistRef[] = [];
      const failed: {
      readonly track: JobJson;
      readonly reason: string;
    }[] = [];

      for (const artist of batch) {
        const match = await io.resolveArtist(artist);

        if (match.kind === "quota") return match;
        if (match.artist === null) {
          failed.push({
            track: artist,
            reason: "No matching artist in the target service.",
          });
        } else {
          resolved.push(match.artist);
        }
      }

      if (resolved.length > 0) {
        const result = await io.followArtists(resolved);

        if (result.kind !== "ok") return result;
      }

      return {
        kind: "ok",
        value: { added: resolved.length, failed },
      } as const;
    });

    if (written.kind === "failed") {
      outcome = {
        added: outcome.added,
        skipped: outcome.skipped,
        failed: outcome.failed.concat(
          batch.map((artist) => ({ track: artist, reason: written.message })),
        ),
      };
    } else {
      outcome = {
        added: outcome.added + written.value.added,
        skipped: outcome.skipped,
        failed: outcome.failed.concat(written.value.failed),
      };
    }
  }

  return outcome;
};

const refLabel = (value: unknown): string => {
  if (typeof value !== "object" || value === null) return "";

  const ref = value as { readonly title?: unknown; readonly name?: unknown };

  if (typeof ref.title === "string") return ref.title;
  if (typeof ref.name === "string") return ref.name;

  return "";
};

const buildRetryCsv = (
  results: readonly TransferResultItem[],
): string => {
  const lines = ["target,status,title,reason"];

  for (const item of results) {
    for (const failure of item.failed) {
      lines.push(
        [
          escapeCsv(item.name),
          "failed",
          escapeCsv(refLabel(failure.track)),
          escapeCsv(failure.reason),
        ].join(","),
      );
    }
  }

  return `${lines.join("\n")}\n`;
};

/** Writes only the rows an earlier job failed, without matching again. */
const runRetry = async (
  io: TransferIo,
  plan: TransferRetryPlan,
): Promise<TransferRunOutcome> => {
  const batchSize = Math.max(1, io.writeBatchSize);
  const results: TransferResultItem[] = [];

  await io.publish({ type: "phase", phase: "writing" });

  const writePlaylist = async (entry: TransferRetryPlan["playlists"][number]) => {
    let added = 0;
    const failed: {
      readonly track: JobJson;
      readonly reason: string;
    }[] = [];

    for (let start = 0; start < entry.tracks.length; start += batchSize) {
      if (await io.isCancelled()) return null;

      const batch = entry.tracks.slice(start, start + batchSize);
      const index = start / batchSize;
      const written = await runWriteStep<number>(
        io,
        `write:${entry.key}:${index}`,
        async () => {
          const result = await io.addToPlaylist(entry.targetId, batch);

          return result.kind === "ok"
            ? { kind: "ok", value: batch.length }
            : result;
        },
      );

      if (written.kind === "failed") {
        failed.push(
          ...batch.map((track) => ({
            track: track as JobJson,
            reason: written.message,
          })),
        );
      } else {
        added += written.value;
      }
    }

    results.push({
      kind: "playlist",
      key: entry.key,
      name: entry.name,
      url: entry.url,
      targetId: entry.targetId,
      added,
      skipped: 0,
      failed,
    });

    return true;
  };

  for (const entry of plan.playlists) {
    if ((await writePlaylist(entry)) === null) {
      return terminal(io, {
        status: "cancelled",
        result: results.length > 0 ? aggregate(results) : null,
      });
    }

    await io.publish({
      type: "progress",
      done: results.length,
      total:
        plan.playlists.length +
        (plan.likedTracks.length > 0 ? 1 : 0) +
        (plan.savedAlbums.length > 0 ? 1 : 0) +
        (plan.followedArtists.length > 0 ? 1 : 0),
      label: `Written ${entry.name}`,
    });
  }

  if (plan.likedTracks.length > 0) {
    let added = 0;
    const failed: {
      readonly track: JobJson;
      readonly reason: string;
    }[] = [];
    const likedTracks = [...plan.likedTracks].reverse();

    for (let start = 0; start < likedTracks.length; start += batchSize) {
      if (await io.isCancelled()) {
        return terminal(io, {
          status: "cancelled",
          result: results.length > 0 ? aggregate(results) : null,
        });
      }

      const batch = likedTracks.slice(start, start + batchSize);
      const index = start / batchSize;
      const written = await runWriteStep<number>(
        io,
        `write:liked-tracks:${index}`,
        async () => {
          const result = await io.likeTracks(batch);

          return result.kind === "ok"
            ? { kind: "ok", value: batch.length }
            : result;
        },
      );

      if (written.kind === "failed") {
        failed.push(
          ...batch.map((track) => ({
            track: track as JobJson,
            reason: written.message,
          })),
        );
      } else {
        added += written.value;
      }
    }

    results.push({
      kind: "liked-tracks",
      key: "liked-tracks",
      name: "Liked songs",
      url: null,
      targetId: null,
      added,
      skipped: 0,
      failed,
    });
  }

  if (plan.savedAlbums.length > 0) {
    const outcome = await writeAlbums(io, {
      kind: "saved-albums",
      key: "saved-albums",
      name: "Saved albums",
      albums: plan.savedAlbums,
    });

    results.push({
      kind: "saved-albums",
      key: "saved-albums",
      name: "Saved albums",
      url: null,
      targetId: null,
      added: outcome.added,
      skipped: outcome.skipped,
      failed: outcome.failed.map((failure) => ({
        track: failure.track as JobJson,
        reason: failure.reason,
      })),
    });
  }

  if (plan.followedArtists.length > 0) {
    const outcome = await writeArtists(io, {
      kind: "followed-artists",
      key: "followed-artists",
      name: "Followed artists",
      artists: plan.followedArtists,
    });

    results.push({
      kind: "followed-artists",
      key: "followed-artists",
      name: "Followed artists",
      url: null,
      targetId: null,
      added: outcome.added,
      skipped: outcome.skipped,
      failed: outcome.failed.map((failure) => ({
        track: failure.track as JobJson,
        reason: failure.reason,
      })),
    });
  }

  const finish = await io.step.do("finish", async () => ({
    reportUrl: await io.writeReport(buildRetryCsv(results)),
  }));

  const result: TransferResult = {
    ...aggregate(results),
    reportUrl: finish.reportUrl,
  };

  await io.publish({ type: "done", result });

  return terminal(io, { status: "succeeded", result });
};

/** Cleans up snapshots once the job can no longer be replayed. */
const terminal = async (
  io: TransferIo,
  outcome: TransferRunOutcome,
): Promise<TransferRunOutcome> => {
  try {
    await io.cleanupSnapshots();
  } catch (cause) {
    // Snapshot cleanup is storage hygiene; the job's own outcome already
    // stands and must not be turned into a failure by an R2 hiccup.
    console.error("Could not clean up a transfer's source snapshots", cause);
  }

  return outcome;
};

const aggregate = (items: readonly TransferResultItem[]): TransferResult => ({
  items: [...items],
  added: items.reduce((total, item) => total + item.added, 0),
  skipped: items.reduce((total, item) => total + item.skipped, 0),
  failed: items.reduce((total, item) => total + item.failed.length, 0),
  reportUrl: null,
});

export const runTransfer = async (
  io: TransferIo,
  input: TransferRunInput,
  options: TransferRunOptions = {},
): Promise<TransferRunOutcome> => {
  if (input.params.retry !== undefined) {
    return runRetry(io, input.params.retry);
  }

  const itemThrottleMs = options.itemThrottleMs ?? defaultItemThrottleMs;

  await io.publish({ type: "phase", phase: "reading" });

  const source = await io.readSource();

  if (source.kind === "failed") {
    await io.publish({ type: "failed", error: source.message });

    return terminal(io, { status: "failed", error: source.message });
  }

  const targets = buildTargets(source.library, input.params);
  const trackTargets = targets.filter(isTrackTarget);

  /** One entry per distinct source track, matched once across every item. */
  const distinct = new Map<string, TrackRef>();
  const occurrences: {
    target: TrackTarget;
    entry: LibraryTrack;
    order: number;
  }[] = [];

  for (const target of trackTargets) {
    target.tracks.forEach((entry, order) => {
      distinct.set(trackIdentity(entry.track), entry.track);
      occurrences.push({ target, entry, order });
    });
  }

  const uniqueTracks = [...distinct.values()];
  const rows: TrackRow[] = [];
  const rowByOccurrence = new Map<string, TrackRow>();
  let lastItemPublish = -Infinity;

  await io.publish({ type: "phase", phase: "matching" });

  const publishItem = async (row: TrackRow): Promise<void> => {
    const now = io.now();

    if (now - lastItemPublish < itemThrottleMs) return;

    lastItemPublish = now;
    await io.publish({ type: "item", item: rowInput(row) });
  };

  for (let start = 0; start < uniqueTracks.length; start += matchBatchSize) {
    const batch = uniqueTracks.slice(start, start + matchBatchSize);
    const batchIndex = start / matchBatchSize;
    let attempt = 0;
    let outcomes: readonly {
      readonly id: string;
      readonly read: MatchRead;
    }[] = [];

    // A catalog search can exhaust YouTube's daily units just as a write can.
    // Sleeping here and replaying the batch is safe: the matcher caches the
    // confident answers it already stored, so only the unfinished tracks are
    // searched again.
    while (true) {
      const stepName =
        attempt === 0
          ? `match:${batchIndex}`
          : `match:${batchIndex}:retry${attempt}`;
      outcomes = await io.step.do(stepName, () =>
        Promise.all(
          batch.map(async (track) => ({
            id: trackIdentity(track),
            read: await io.match(track),
          })),
        ),
      );

      const exhausted = outcomes.find(
        (outcome): outcome is {
          readonly id: string;
          readonly read: Extract<MatchRead, { kind: "quota" }>;
        } => outcome.read.kind === "quota",
      );

      if (exhausted === undefined) break;

      await io.publish({
        type: "quota_wait",
        resumesAtMs: exhausted.read.resumesAtMs,
      });
      await io.step.sleep(
        `quota:match:${batchIndex}:${attempt}`,
        Math.max(0, exhausted.read.resumesAtMs - io.now()),
      );
      attempt += 1;

      if (attempt > 5) {
        const error = "The target's quota did not reset after five waits.";
        await io.publish({ type: "failed", error });

        return terminal(io, { status: "failed", error });
      }
    }

    // The step returns identities with their outcomes, so a replay maps the
    // answer to the track it was found for rather than to an array position.
    const byTrack = new Map(
      outcomes.map((outcome) => [outcome.id, outcome.read] as const),
    );

    const newRows: TrackRow[] = [];

    for (const occurrence of occurrences) {
      const identity = trackIdentity(occurrence.entry.track);
      const read = byTrack.get(identity);

      if (read === undefined) continue;

      const itemKey = `${occurrence.target.key}#${occurrence.order}`;

      if (rowByOccurrence.has(itemKey)) continue;

      const targetKey = occurrence.target.key;
      const sourceTrack = occurrence.entry.track;
      const status: JobItemStatus =
        read.kind === "ok"
          ? read.outcome.status === "confident"
            ? "matched"
            : read.outcome.status
          : "failed";
      const chosen = read.kind === "ok" ? read.outcome.best : null;
      const candidates = read.kind === "ok" ? read.outcome.candidates : [];
      const reason =
        read.kind === "ok"
          ? read.outcome.best === null
            ? "No match was found."
            : null
          : read.kind === "failed"
            ? read.message
            : "The target's quota was exhausted.";
      const inputItem: JobItemInput = {
        itemKey,
        status,
        source: {
          itemKey: targetKey,
          kind: occurrence.target.kind,
          track: sourceTrack,
          addedAt: occurrence.entry.addedAt,
        },
        chosen,
        candidates,
      };
      const row: TrackRow = {
        targetKey,
        targetName: occurrence.target.name,
        order: occurrence.order,
        addedAt: occurrence.entry.addedAt,
        track: sourceTrack,
        input: inputItem,
        status,
        chosen,
        candidates,
        reason,
      };

      rows.push(row);
      newRows.push(row);
      rowByOccurrence.set(itemKey, row);
    }

    if (newRows.length > 0) await io.storeItems(newRows.map(rowInput));

    const done = Math.min(start + batch.length, uniqueTracks.length);

    await io.publish({
      type: "progress",
      done,
      total: uniqueTracks.length,
      label: `Matched ${done} of ${uniqueTracks.length}`,
    });

    for (const row of newRows) await publishItem(row);
  }

  // Every review/missing row is offered to a person unless auto-accept is on.
  const counts = reviewCounts(rows);

  if (!input.params.autoAccept && counts.review + counts.missing > 0) {
    await io.publish({ type: "needs_review", counts });

    const payload = reviewPayload(
      await io.step.waitForEvent<unknown>("review-submitted", {
        type: "review-submitted",
        timeout: "14 days",
      }),
    );

    if (payload === null) {
      const error = "The review did not arrive in the expected shape.";
      await io.publish({ type: "failed", error });

      return terminal(io, { status: "failed", error });
    }

    const decisions = new Map(
      payload.decisions.map((entry) => [entry.itemKey, entry.decision]),
    );

    for (const [index, row] of rows.entries()) {
      if (row.status !== "review" && row.status !== "missing") continue;

      const decision = decisions.get(row.input.itemKey);

      if (decision === undefined) {
        const error = `${row.input.itemKey} needs a decision before the transfer can continue.`;
        await io.publish({ type: "failed", error });

        return terminal(io, { status: "failed", error });
      }

      const applied = applyDecision(row, decision);

      if ("error" in applied) {
        await io.publish({ type: "failed", error: applied.error });

        return terminal(io, { status: "failed", error: applied.error });
      }

      rows[index] = applied;
    }

    await io.storeItems(rows.map(rowInput));

    for (const row of rows) await publishItem(row);
  } else if (input.params.autoAccept) {
    for (const [index, row] of rows.entries()) {
      if (row.status === "review" && row.chosen !== null) {
        rows[index] = withStatus(row, "matched", row.chosen);
      } else if (row.status === "review" || row.status === "missing") {
        rows[index] = withStatus(row, "skipped", null);
      }
    }

    await io.storeItems(rows.map(rowInput));
  }

  await io.publish({ type: "phase", phase: "writing" });

  const results: TransferResultItem[] = [];

  const rowsFor = (key: string): TrackRow[] =>
    rows
      .filter((row) => row.targetKey === key)
      .sort((a, b) => a.order - b.order);

  for (const target of targets) {
    if (await io.isCancelled()) {
      return terminal(io, {
        status: "cancelled",
        result: results.length > 0 ? aggregate(results) : null,
      });
    }

    let outcome: WriteOutcome;
    let playlistId: string | null = null;
    let url: string | null = null;

    switch (target.kind) {
      case "playlist": {
        const written = await writePlaylist(io, target, rowsFor(target.key));

        outcome = written.outcome;
        playlistId = written.playlistId;
        url = written.url;
        break;
      }
      case "liked-tracks":
        outcome = await writeLiked(io, target, rowsFor(target.key));
        break;
      case "saved-albums":
        outcome = await writeAlbums(io, target);
        break;
      case "followed-artists":
        outcome = await writeArtists(io, target);
        break;
    }

    if (isTrackTarget(target)) {
      await io.storeItems(rowsFor(target.key).map(rowInput));
    }

    results.push({
      kind: target.kind,
      key: target.key,
      name: target.name,
      url,
      targetId: target.kind === "playlist" ? playlistId : null,
      added: outcome.added,
      skipped: outcome.skipped,
      failed: outcome.failed.map((failure) => ({
        track: failure.track as JobJson,
        reason: failure.reason,
      })),
    });

    await io.publish({
      type: "progress",
      done: results.length,
      total: targets.length,
      label: `Written ${target.name}`,
    });
  }

  const finish = await io.step.do("finish", async () => {
    const csv = buildCsv(rows, results);
    const reportUrl = await io.writeReport(csv);

    return { reportUrl };
  });

  const result: TransferResult = {
    ...aggregate(results),
    reportUrl: finish.reportUrl,
  };

  await io.publish({ type: "done", result });

  return terminal(io, { status: "succeeded", result });
};