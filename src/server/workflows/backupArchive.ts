import { Effect, Stream } from "effect";

import {
  archiveFormat,
  archiveVersion,
  type ArchiveCounts,
  type ArchiveHistoryPlay,
  type ArchiveTrack,
} from "~/api/archive";
import type { BackupInclude } from "~/api/backups";
import type { ServiceId } from "~/api/services";

import type {
  LibraryReader,
  Page,
  ServiceConnection,
} from "../services/MusicService";
import type { LibraryTrack, PlaylistRef } from "../services/model";
import type { ExportedPlay, ExportPage } from "../userStore/query";
import type { ArchiveTextWriter } from "./archiveWriter";

/**
 * Streams one account's library and history into an archive (T21).
 *
 * The document is written category by category so a huge library never has to
 * fit in memory: playlists are listed first (their count drives the progress
 * bar), then each playlist's tracks are read and written, then the library
 * lists, then the history pages. Everything here is injectable, so the round
 * trip test runs the same writer against fake services without a Worker.
 */

export interface BackupHistorySource {
  /** The account's canonical play count, so progress has a total. */
  readonly total: number;
  readonly page: (
    cursor: number | null,
    limit: number,
  ) => Promise<ExportPage>;
}

export interface BackupArchiveInput {
  readonly service: ServiceId;
  readonly displayName: string | null;
  readonly include: BackupInclude;
  readonly library: LibraryReader;
  readonly connection: () => Promise<ServiceConnection>;
  /** Null when history is not included. */
  readonly history: BackupHistorySource | null;
  readonly now?: () => number;
}

export interface BackupProgress {
  phase(phase: string): Promise<void>;
  playlist(done: number, total: number, name: string): Promise<void>;
  history?(done: number, total: number): Promise<void>;
}

export type BackupArchiveOutcome =
  | { readonly status: "ok"; readonly createdAt: string; readonly counts: ArchiveCounts }
  | { readonly status: "cancelled" };

const historyPageSize = 500;

const collect = <A>(stream: Stream.Stream<Page<A>, unknown>): Promise<readonly A[]> =>
  Effect.runPromise(
    Stream.runCollect(stream).pipe(
      Effect.map((pages) => pages.flat() as readonly A[]),
    ),
  );

/**
 * Writes every page of a library list into the open JSON array.
 *
 * The Effect stream is consumed page by page and each page is serialised into
 * the writer before the next is read, so a large liked-tracks list adds one
 * page to memory rather than the whole list.
 */
const writePages = async <A extends object>(
  stream: Stream.Stream<Page<A>, unknown>,
  writer: ArchiveTextWriter,
  map: (entry: A) => object = (entry) => entry,
): Promise<number> => {
  let written = 0;

  await Effect.runPromise(
    Stream.runForEach(stream, (page) =>
      Effect.promise(async () => {
        let chunk = "";

        for (const entry of page) {
          chunk += `${written === 0 ? "" : ","}${JSON.stringify(map(entry))}`;
          written += 1;
        }

        if (chunk !== "") await writer.write(chunk);
      }),
    ),
  );

  return written;
};

const archiveTrack = (entry: LibraryTrack): ArchiveTrack => ({
  ...entry.track,
  addedAt: entry.addedAt,
});

const archivePlay = (play: ExportedPlay): ArchiveHistoryPlay => ({
  track: {
    service: play.track.service,
    id: play.track.id,
    isrc: play.track.isrc,
    title: play.track.title,
    artists: [...play.track.artists],
    album: play.track.album,
    durationMs: play.track.durationMs,
    imageUrl: play.track.imageUrl,
    url: play.track.url,
  },
  playedAt: new Date(play.playedAtMs).toISOString(),
  msPlayed: play.msPlayed,
  source: play.source,
});

interface ArchivePlaylistDocument {
  readonly id: string;
  readonly name: string;
  readonly description: string | null;
  readonly public: boolean;
  readonly collaborative: boolean;
  readonly tracks: readonly ArchiveTrack[];
}

const playlistDocument = (
  playlist: PlaylistRef,
  tracks: readonly LibraryTrack[],
): ArchivePlaylistDocument => ({
  id: playlist.id,
  name: playlist.name,
  description: playlist.description ?? null,
  public: playlist.public ?? false,
  collaborative: playlist.collaborative ?? false,
  tracks: tracks.map(archiveTrack),
});

/**
 * Writes the archive and returns what it contains.
 *
 * `shouldStop` is checked between playlists and history pages so a cancelled
 * job stops spending the service's quota and R2 space on a backup nobody
 * wants; the caller aborts the writer and leaves the job row cancelled.
 */
export const writeBackupArchive = async (
  input: BackupArchiveInput,
  writer: ArchiveTextWriter,
  progress: BackupProgress,
  shouldStop: () => Promise<boolean> = async () => false,
): Promise<BackupArchiveOutcome> => {
  const now = input.now ?? Date.now;
  const createdAt = new Date(now()).toISOString();
  const connection = await input.connection();

  await progress.phase("Reading library");

  const playlists = input.include.playlists
    ? await collect(input.library.playlists(connection))
    : [];

  await writer.write(
    `{"format":${JSON.stringify(archiveFormat)},"version":${archiveVersion},"createdAt":${JSON.stringify(createdAt)},"source":${JSON.stringify({ service: input.service, displayName: input.displayName })},"playlists":[`,
  );

  let written = 0;

  for (const playlist of playlists) {
    if (await shouldStop()) return { status: "cancelled" };

    const tracks = await collect(
      input.library.playlistItems(connection, playlist.id),
    );

    await writer.write(
      `${written === 0 ? "" : ","}${JSON.stringify(playlistDocument(playlist, tracks))}`,
    );
    written += 1;

    await progress.playlist(written, playlists.length, playlist.name);
  }

  // The three library lists stream in the same way the playlists did: read a
  // page, write its rows, count them. Only the file-format arrays themselves
  // must stay in one JSON array.
  await writer.write('],"likedTracks":[');

  let likedTracks = 0;

  if (input.include.likedTracks) {
    await writePages(input.library.likedTracks(connection), writer, archiveTrack).then(
      (count) => {
        likedTracks = count;
      },
    );
  }

  await writer.write('],"savedAlbums":[');

  let savedAlbums = 0;

  if (input.include.savedAlbums) {
    await writePages(input.library.savedAlbums(connection), writer).then(
      (count) => {
        savedAlbums = count;
      },
    );
  }

  await writer.write('],"followedArtists":[');

  let followedArtists = 0;

  if (input.include.followedArtists) {
    await writePages(input.library.followedArtists(connection), writer).then(
      (count) => {
        followedArtists = count;
      },
    );
  }

  await writer.write('],"history":[');

  let historyCount = 0;

  if (input.history !== null) {
    await progress.phase("Reading history");

    let cursor: number | null = null;

    do {
      if (await shouldStop()) return { status: "cancelled" };

      const page = await input.history.page(cursor, historyPageSize);
      let chunk = "";

      for (const play of page.rows) {
        chunk += `${historyCount === 0 ? "" : ","}${JSON.stringify(archivePlay(play))}`;
        historyCount += 1;
      }

      if (chunk !== "") await writer.write(chunk);

      await progress.history?.(historyCount, input.history.total);
      cursor = page.nextCursor;
    } while (cursor !== null);
  }

  await writer.write("]}");

  return {
    status: "ok",
    createdAt,
    counts: {
      playlists: playlists.length,
      likedTracks,
      savedAlbums,
      followedArtists,
      history: historyCount,
    },
  };
};
