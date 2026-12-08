import { Effect, Option, Stream } from "effect";
import type { Schema } from "effect";
import { describe, expect, it } from "vitest";

import type { TransferParams } from "~/api/transfers";
import { parseArchiveText } from "~/api/archive";
import type { JobEvent, JobItemInput } from "~/api/jobs";
import type {
  AlbumRef,
  ArtistRef,
  LibraryTrack,
  PlaylistRef,
  TrackRef,
} from "~/server/services/model";
import { fakeService } from "~/server/services/testDoubles";
import type { LibraryReader, LibraryWriter } from "~/server/services/MusicService";

import { gzipTextWriter, gunzip, memorySink } from "./archiveWriter";
import {
  writeBackupArchive,
  type BackupHistorySource,
} from "./backupArchive";
import { createTransferIo } from "./transferIo";
import { runTransfer, type TransferStep } from "./transferRun";

/**
 * The acceptance case: a library backed up from service A restores into
 * service B with the same playlists in the same order.
 *
 * The backup half runs the real writer over a fake `LibraryReader`; the
 * restore half runs T20's real orchestration with the archive as its source.
 */

const sourceTrack = (id: string, title: string): TrackRef => ({
  service: "soundcloud",
  id,
  title,
  artists: ["The Artist"],
  album: "The Album",
  durationMs: 180_000,
  isrc: null,
  imageUrl: null,
  url: null,
});

const libraryTrack = (id: string, title: string): LibraryTrack => ({
  track: sourceTrack(id, title),
  addedAt: "2026-01-01T00:00:00.000Z",
});

const playlist = (id: string, name: string): PlaylistRef => ({
  service: "soundcloud",
  id,
  name,
  description: `${name} description`,
  public: false,
  collaborative: false,
  ownedByUser: true,
  trackCount: 2,
  imageUrl: null,
  url: null,
});

const sourceLibrary = (): LibraryReader => {
  const pages = new Map<string, readonly LibraryTrack[]>([
    ["p1", [libraryTrack("a", "First"), libraryTrack("b", "Second")]],
    ["p2", [libraryTrack("c", "Third")]],
  ]);

  return {
    playlists: () =>
      Stream.succeed([playlist("p1", "Chill"), playlist("p2", "Focus")]),
    playlistItems: (_connection, id) => Stream.succeed(pages.get(id) ?? []),
    likedTracks: () =>
      Stream.succeed([libraryTrack("l1", "Liked One")]),
    savedAlbums: () =>
      Stream.succeed([
        { service: "soundcloud", id: "al1", title: "Saved Album", artists: ["The Artist"] },
      ] satisfies AlbumRef[]),
    followedArtists: () =>
      Stream.succeed([
        { service: "soundcloud", id: "ar1", name: "Followed Artist" },
      ] satisfies ArtistRef[]),
  };
};

const include = {
  playlists: true,
  likedTracks: true,
  savedAlbums: true,
  followedArtists: true,
  history: true,
};

const connect = async () => ({
  identityId: "identity-a",
  externalUserId: "soundcloud-user",
  accessToken: "token",
  scopes: [],
});

const exportedTrack = (id: string, title: string) => ({
  service: "soundcloud" as const,
  id,
  title,
  artists: ["The Artist"],
  album: "The Album" as string | null,
  durationMs: 180_000 as number | null,
  isrc: null as string | null,
  imageUrl: null as string | null,
  url: null as string | null,
});

const history: BackupHistorySource = {
  total: 2,
  page: async (cursor) => ({
    rows: [
      {
        track: exportedTrack("h1", "History One"),
        source: "soundcloud" as const,
        sourcePlayId: "play-1",
        playedAtMs: 1_700_000_000_000,
        msPlayed: 180_000,
        precision: "exact" as const,
      },
      {
        track: exportedTrack("h2", "History Two"),
        source: "soundcloud" as const,
        sourcePlayId: "play-2",
        playedAtMs: 1_700_000_100_000,
        msPlayed: 180_000,
        precision: "exact" as const,
      },
    ].slice(cursor === null ? 0 : 2),
    nextCursor: cursor === null ? 2 : null,
  }),
};

class FakeSteps implements TransferStep {
  readonly cache = new Map<string, unknown>();

  async do<A>(name: string, run: () => Promise<A>): Promise<A> {
    if (this.cache.has(name)) return this.cache.get(name) as A;

    const value = await run();

    this.cache.set(name, value);

    return value;
  }

  async sleep(): Promise<void> {}

  async waitForEvent<T>(): Promise<T> {
    return undefined as T;
  }
}

interface Written {
  readonly name: string;
  tracks: string[];
}

const targetWriter = (created: Written[]): LibraryWriter => {
  const ids = new Map<string, Written>();

  return {
  createPlaylist: (_connection, newPlaylist) => {
    const id = `created-${created.length + 1}`;
    const entry: Written = { name: newPlaylist.name, tracks: [] };

    created.push(entry);
    ids.set(id, entry);

    return Effect.succeed({
      service: "spotify" as const,
      id,
      name: newPlaylist.name,
      description: newPlaylist.description ?? null,
      public: false,
      collaborative: false,
      ownedByUser: true,
      trackCount: 0,
      imageUrl: null,
      url: null,
    });
  },
  addToPlaylist: (_connection, playlistId, tracks) =>
    Effect.sync(() => {
      ids.get(playlistId)?.tracks.push(...tracks.map((track) => track.title));
    }),
  likeTracks: () => Effect.void,
  saveAlbums: () => Effect.void,
  followArtists: () => Effect.void,
  };
};

const transferParams = (): TransferParams => ({
  source: { type: "archive", uploadId: "upload-1" },
  target: "spotify",
  items: {
    playlists: "all",
    likedTracks: false,
    savedAlbums: false,
    followedArtists: false,
  },
  autoAccept: true,
});

describe("a backup restored into a second service", () => {
  it("keeps the playlists and their tracks in the same order", async () => {
    const sink = memorySink();
    const writer = gzipTextWriter(sink);
    const playlistProgress: string[] = [];

    const outcome = await writeBackupArchive(
      {
        service: "soundcloud",
        displayName: "Oscar",
        include,
        library: sourceLibrary(),
        connection: connect,
        history,
        now: () => 1_754_000_000_000,
      },
      writer,
      {
        phase: async () => {},
        playlist: async (_done, _total, name) => {
          playlistProgress.push(name);
        },
        history: async () => {},
      },
    );

    await writer.finish();

    expect(outcome.status).toBe("ok");
    expect(playlistProgress).toEqual(["Chill", "Focus"]);

    // The stored object is gzip; the restore reader sees the JSON inside it.
    const text = new TextDecoder().decode(await gunzip(sink.bytes()));
    const parsed = parseArchiveText(text);

    expect(parsed.kind, parsed.kind === "invalid" ? parsed.reason : "").toBe("ok");

    if (parsed.kind !== "ok") return;

    expect(parsed.archive.history.map((play) => play.playedAt)).toEqual([
      "2023-11-14T22:13:20.000Z",
      "2023-11-14T22:15:00.000Z",
    ]);
    expect(parsed.archive.playlists.map((entry) => entry.name)).toEqual([
      "Chill",
      "Focus",
    ]);

    const steps = new FakeSteps();
    const values = new Map<string, Schema.Json>();
    const created: Written[] = [];
    const events: JobEvent[] = [];
    const stored: JobItemInput[] = [];

    // A tiny R2 stand-in: T20's archive read only needs `get().json()`.
    // oxlint-disable-next-line quality/no-chained-type-assertions -- a partial R2 binding is enough for the archive read
    const bucket = {
      get: async () => ({
        json: async (): Promise<Schema.Json> => JSON.parse(text) as Schema.Json,
      }),
    } as unknown as R2Bucket;

    const io = createTransferIo({
      jobId: "job-restore",
      accountId: "account-1",
      snapshots: {
        put: async (key, value) => {
          values.set(key, structuredClone(value) as Schema.Json);
        },
        get: async (key) => {
          const value = values.get(key);

          return value === undefined ? undefined : structuredClone(value);
        },
        cleanup: async () => values.clear(),
      },
      step: steps,
      publish: async (event) => {
        events.push(event);
      },
      storeItems: async (items) => {
        stored.push(...items);
      },
      source: {
        kind: "archive",
        bucket,
        accountId: "account-1",
        uploadId: "upload-1",
        selection: transferParams().items,
      },
      target: {
        service: fakeService("spotify", {
          libraryWrite: Option.some(targetWriter(created)),
        }),
        connection: async () => ({
          identityId: "identity-b",
          externalUserId: "spotify-user",
          accessToken: "token",
          scopes: [],
        }),
      },
      matcher: {
        match: () => Effect.die("an archive restore never searches a catalog"),
      },
      isCancelled: async () => false,
      writeReport: async () => null,
    });

    const restored = await runTransfer(io, {
      accountId: "account-1",
      jobId: "job-restore",
      params: transferParams(),
    });

    expect(restored.status).toBe("succeeded");
    expect(created.map((entry) => entry.name)).toEqual(["Chill", "Focus"]);
    expect(created.map((entry) => entry.tracks)).toEqual([
      ["First", "Second"],
      ["Third"],
    ]);
  });
});
