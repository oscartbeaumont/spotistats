import { Schema } from "effect";

import {
  AlbumRef,
  ArtistRef,
  PlaySource,
  TrackRef,
} from "~/server/services/model";

import { ServiceId } from "./services";

/**
 * The Everyplay archive (ARCHITECTURE §7.3, T21).
 *
 * One versioned JSON document holds a whole library and, optionally, the
 * account's listening history. It is written by a backup, uploaded again to
 * restore, and read by the browser importer for an Everyplay export (T18), so
 * all three share these definitions.
 *
 * Every category is required in v1, even when empty: a restore that silently
 * reads a missing playlist list as "no playlists" would look successful while
 * dropping the library. A file without them is refused with a reason instead.
 */

export const archiveFormat = "everyplay-archive";
/** Archives written before the Everyplay rename still restore and import. */
export const legacyArchiveFormat = "spotistats-archive";
export const archiveVersion = 1;

/**
 * The largest restore archive this build accepts, compressed or decompressed.
 *
 * The upload path reads the whole file, decompresses it and parses the JSON,
 * so the isolate holds several copies at once until streaming exists. 25 MB is
 * the largest library that fits without risking an out-of-memory; the client
 * imports this constant so both sides refuse the same file with the same
 * sentence.
 */
export const maxRestoreArchiveBytes = 25 * 1024 * 1024;

/** A track in a library list, with when it was saved where the source knows. */
export const ArchiveTrack = Schema.Struct({
  ...TrackRef.fields,
  addedAt: Schema.optional(Schema.NullOr(Schema.String)),
});

export type ArchiveTrack = typeof ArchiveTrack.Type;

/**
 * One playlist in the archive.
 *
 * Unlike `PlaylistRef` this carries no service id or ownership: an archive is
 * a portable copy, and the restore recreates it in whichever target service
 * the person chooses. `id` is kept when the source had one less as an
 * identity hint than as something to write.
 */
export const ArchivePlaylist = Schema.Struct({
  id: Schema.optional(Schema.String),
  name: Schema.String,
  description: Schema.optional(Schema.NullOr(Schema.String)),
  public: Schema.optional(Schema.NullOr(Schema.Boolean)),
  collaborative: Schema.optional(Schema.NullOr(Schema.Boolean)),
  tracks: Schema.Array(ArchiveTrack),
});

export type ArchivePlaylist = typeof ArchivePlaylist.Type;

/** One listen, with the ISO timestamp the archive format documents. */
export const ArchiveHistoryPlay = Schema.Struct({
  track: TrackRef,
  /** ISO 8601, from `playedAtMs`. */
  playedAt: Schema.String.check(Schema.isMinLength(1)),
  msPlayed: Schema.optional(Schema.NullOr(Schema.Finite)),
  /** A `PlaySource`, so a restored history keeps where it came from. */
  source: PlaySource,
});

export type ArchiveHistoryPlay = typeof ArchiveHistoryPlay.Type;

export const ArchiveSource = Schema.Struct({
  service: ServiceId,
  displayName: Schema.NullOr(Schema.String),
});

export type ArchiveSource = typeof ArchiveSource.Type;

/** The v1 document. The version is part of the schema, not a number to check later. */
export const Archive = Schema.Struct({
  format: Schema.Literals([archiveFormat, legacyArchiveFormat]),
  version: Schema.Literal(archiveVersion),
  /** ISO 8601, when the backup ran. */
  createdAt: Schema.String.check(Schema.isMinLength(1)),
  source: ArchiveSource,
  playlists: Schema.Array(ArchivePlaylist),
  likedTracks: Schema.Array(ArchiveTrack),
  savedAlbums: Schema.Array(AlbumRef),
  followedArtists: Schema.Array(ArtistRef),
  history: Schema.Array(ArchiveHistoryPlay),
});

export type Archive = typeof Archive.Type;

/** What an archive holds, for the Library page and the upload confirmation. */
export const ArchiveCounts = Schema.Struct({
  playlists: Schema.Finite,
  likedTracks: Schema.Finite,
  savedAlbums: Schema.Finite,
  followedArtists: Schema.Finite,
  history: Schema.Finite,
});

export type ArchiveCounts = typeof ArchiveCounts.Type;

export const archiveCounts = (archive: Archive): ArchiveCounts => ({
  playlists: archive.playlists.length,
  likedTracks: archive.likedTracks.length,
  savedAlbums: archive.savedAlbums.length,
  followedArtists: archive.followedArtists.length,
  history: archive.history.length,
});

/** A file this build cannot restore, with a sentence a person can act on. */
export class InvalidArchive extends Schema.TaggedError<
  InvalidArchive,
  { readonly brand: unique symbol }
>()("InvalidArchive", {
  reason: Schema.String,
}) {}

export type ArchiveParse =
  | { readonly kind: "ok"; readonly archive: Archive }
  | { readonly kind: "invalid"; readonly reason: string };

const invalid = (reason: string): ArchiveParse => ({ kind: "invalid", reason });

/**
 * Reads an archive document, explaining the first thing that is wrong.
 *
 * The format and version are checked before the full schema so a random JSON
 * file says "not an Everyplay archive" and an older or newer backup says which
 * version it is, rather than both reporting a field name from deep inside the
 * document.
 */
export const parseArchive = (value: unknown): ArchiveParse => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return invalid("This file is not an Everyplay archive.");
  }

  const record = value as { readonly format?: unknown; readonly version?: unknown };

  if (record.format !== archiveFormat && record.format !== legacyArchiveFormat) {
    return invalid("This file is not an Everyplay archive.");
  }

  if (record.version !== archiveVersion) {
    if (typeof record.version === "number" && record.version > archiveVersion) {
      return invalid(
        `This archive was made by a newer version of Everyplay (v${record.version}). Download a fresh backup.`,
      );
    }

    return invalid(
      `This Everyplay archive version is not supported. Restore needs version ${archiveVersion}.`,
    );
  }

  const decoded = Schema.decodeUnknownResult(Archive)(value);

  if (decoded._tag === "Failure") {
    return invalid(`This archive is not valid: ${decoded.failure.message}`);
  }

  return { kind: "ok", archive: decoded.success };
};

/**
 * Parses the text of an archive file.
 *
 * JSON syntax errors get the same "not an archive" wording as a wrong format:
 * the browser cannot tell a renamed text file from a corrupt download, and the
 * person's next action is the same either way.
 */
export const parseArchiveText = (text: string): ArchiveParse => {
  let value: unknown;

  try {
    value = JSON.parse(text);
  } catch {
    return invalid("This file is not an Everyplay archive.");
  }

  return parseArchive(value);
};

/**
 * The archive's download filename (ARCHITECTURE §7.3).
 *
 * The date is the backup's creation day so two backups of one service never
 * collide in a downloads folder, and the service keeps them identifiable
 * without opening the JSON.
 */
export const archiveFilename = (
  service: string,
  createdAtIso: string,
): string => {
  const day = createdAtIso.slice(0, 10);
  const safeDay = /^\d{4}-\d{2}-\d{2}$/.test(day)
    ? day
    : new Date().toISOString().slice(0, 10);

  return `everyplay-${service}-${safeDay}.json.gz`;
};
